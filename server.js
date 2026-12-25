import {ordinary} from './public/roles.js';
import {notifications} from './notifications.js';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {Conflict} from './storage.js';
import {
  accessFor, BadRequest, directoryId, fileKey, localId, mergeAdminChanges, needsFile,
  projectState, recordResponse, validateOrganizations
} from './records.js';

const publicRoot = fileURLToPath(new URL('./public/', import.meta.url));
const stateKey = 'state.json';
const megabyte = 1024 * 1024;
const fileLimit = 25 * megabyte;
const contentTypes = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8'};
const publicAsset = /^\/(?:[a-z0-9-]+\.(?:js|css|csv)|vendor\/(?:pdf\.mjs|pdf\.worker\.mjs|LICENSE))$/;

function send(response, status, payload, headers = {}) {
  const json = payload !== undefined && !Buffer.isBuffer(payload) && typeof payload !== 'string';
  response.writeHead(status, {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    ...(json ? {'Content-Type': 'application/json; charset=utf-8'} : {}), ...headers
  });
  response.end(json ? JSON.stringify(payload) : payload);
}

async function body(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw new BadRequest('Upload exceeds the allowed size.');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new BadRequest('Upload exceeds the allowed size.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function jsonBody(request, limit = 12 * megabyte) {
  const bytes = await body(request, limit);
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
    return value;
  } catch {
    throw new BadRequest('Expected a JSON object.');
  }
}

async function latest(storage) {
  const stored = await storage.read(stateKey);
  return stored ? {state: JSON.parse(stored.bytes), revision: stored.revision} : {state: {organizations: []}, revision: null};
}

function encode(state) {
  return Buffer.from(JSON.stringify(state));
}

function decodeBackup(backup) {
  if (backup.format !== 'staff-acknowledgments-browser-backup' || backup.version !== 1 ||
      !Array.isArray(backup.attachments) || !Array.isArray(backup.missingFiles) || backup.missingFiles.length) {
    throw new BadRequest('Choose a version 1 browser migration backup with no missing attachments.');
  }
  const organizations = validateOrganizations(backup.organizations);
  if (!organizations.length) throw new BadRequest('The backup contains no organizations.');
  const required = new Set();
  for (const organization of organizations) {
    for (const person of organization.staff) person.entraVerified = false;
    for (const item of organization.assignments) delete item.assignedAt;
    for (const document of organization.docs) {
      if (needsFile(document)) required.add(fileKey(organization.id, document.id));
    }
  }
  for (const item of backup.attachments) {
    if (!item || !localId(item.organizationId) || !localId(item.documentId) ||
        typeof item.base64 !== 'string' || item.base64.length > Math.ceil(fileLimit / 3) * 4 ||
        !required.delete(fileKey(item.organizationId, item.documentId))) {
      throw new BadRequest('Unexpected, duplicate, or oversized attachment in backup.');
    }
    const bytes = Buffer.from(item.base64, 'base64');
    if (bytes.length > fileLimit || bytes.length !== item.size ||
        createHash('sha256').update(bytes).digest('hex') !== item.sha256) {
      throw new BadRequest('An attachment failed its integrity check.');
    }
  }
  if (required.size) throw new BadRequest('The backup is missing at least one document attachment.');
  return organizations;
}

export function createApplication({storage, mail, identify, authRoute, ownerIdentity, migrateLimit = 128 * megabyte}) {
  return async (request, response) => {
    try {
      const url = new URL(request.url, 'http://application.invalid');
      const pathname = url.pathname;
      const method = request.method;
      if (method === 'GET' && pathname === '/health') return send(response, 200, {status: 'up'});
      if (pathname.startsWith('/auth/') && authRoute) return await authRoute(request, response, url);
      if (method === 'GET' && (pathname === '/' || publicAsset.test(pathname))) {
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        return send(response, 200, await readFile(resolve(publicRoot, file)), {
          'Content-Type': contentTypes[extname(file)] || 'text/plain; charset=utf-8',
          'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; worker-src 'self' blob:; font-src 'self' blob: data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'"
        });
      }
      if (!pathname.startsWith('/api/')) return send(response, 404, {error: 'Not found.'});
      const identity = await identify(request);
      if (!identity) return send(response, 401, {error: 'Microsoft sign-in is required.'});
      if (method !== 'GET' && request.headers['x-acknowledgment-request'] !== '1') {
        return send(response, 403, {error: 'Use the signed-in application to make changes.'});
      }
      const {state, revision} = await latest(storage);
      const access = accessFor(state, identity, ownerIdentity);
      if (!access.owner && !Object.keys(access.memberships).length) return send(response, 403, {error: 'Your Entra account is not linked and enabled for an organization.'});

      if (method === 'GET' && pathname === '/api/session') {
        return send(response, 200, {revision, ...access, organizations: projectState(state, access, ownerIdentity)});
      }
      if (method === 'PUT' && pathname === '/api/admin/organizations') {
        if (!access.owner && !Object.values(access.memberships).some(g => g.grants.includes('directory') || g.grants.includes('publish'))) {
          return send(response, 403, {error: 'Organization admin access is required.'});
        }
        const input = await jsonBody(request);
        if (input.revision !== revision) throw new Conflict('Records changed since this page loaded. Reload before saving.');
        const organizations = mergeAdminChanges(state.organizations, input.organizations, access, ownerIdentity);
        const old = new Set(state.organizations.flatMap((organization) => organization.docs.map((document) => fileKey(organization.id, document.id))));
        for (const organization of organizations) {
          for (const document of organization.docs) {
            const key = fileKey(organization.id, document.id);
            if (needsFile(document) && !old.has(key) && !await storage.read(key)) throw new BadRequest('An uploaded attachment is missing.');
          }
        }
        const next = await storage.write(stateKey, encode({organizations}), revision);
        void mail?.tick();
        return send(response, 200, {revision:next});
      }

      if (method === 'POST' && pathname === '/api/admin/migration') {
        if (!access.owner) return send(response, 403, {error: 'Only the application owner can import a migration backup.'});
        if (state.organizations.length) throw new Conflict('Migration import is available only before creating organization records.');
        const input = await jsonBody(request, migrateLimit);
        const organizations = decodeBackup(input);
        for (const item of input.attachments) {
          const key = fileKey(item.organizationId, item.documentId);
          const bytes = Buffer.from(item.base64, 'base64');
          const existing = await storage.read(key);
          if (existing) {
            if (!existing.bytes.equals(bytes)) throw new Conflict('A different attachment already occupies a migration file ID.');
          } else await storage.write(key, bytes, null);
        }
        const next = await storage.write(stateKey, encode({organizations}), revision);
        return send(response, 200, {revision: next, organizations: organizations.length, staff: organizations.reduce((count, item) => count + item.staff.length, 0)});
      }

      const inbox = pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/notifications$/i);
      if (inbox && ['GET','POST'].includes(method)) {
        const id = inbox[1];
        if (!access.memberships[id]?.grants.includes('notify')) return send(response,403,{error:'Admin access required.'});
        if (!mail) return send(response,503,{error:'Email service is disabled.'});
        const result = method === 'POST' ? await mail.run(id,true) : {};
        return send(response,200,{...result,log:await mail.history(id)});
      }
      const route = pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/(files|responses|staff-access|invite)\/([a-z0-9-]+)$/i);
      if (!route || !localId(route[1]) || !localId(route[3])) return send(response, 404, {error: 'Not found.'});
      const [, orgId, type, id] = route;
      const grant = access.memberships[orgId];
      if (!grant) return send(response, 404, {error: 'Organization not found.'});
      const organization = state.organizations.find((item) => item.id === orgId);
      const admin = grant.role === 'admin' || grant.role === 'owner';
      const protectedAccount = person => person?.entra?.tenantId?.toLowerCase()===ownerIdentity.tenantId && person?.entra?.objectId?.toLowerCase()===ownerIdentity.objectId;
      if (type==='invite' && method==='POST') {
        const person=organization.staff.find(p=>p.id===id);
        if (!grant.grants.includes('directory') || organization.removed || !person ||
          (!admin && !ordinary(person)) || (!access.owner && protectedAccount(person))) return send(response,403,{error:'Invitation unavailable.'});
        if(!mail) return send(response,503,{error:'Email service is disabled.'});
        if(!person.entraVerified || !person.entra || person.entra.tenantId.toLowerCase()!==organization.entraSettings?.tenantId?.toLowerCase() ||
          !person.email || /[,;<>]/.test(person.email)) throw new BadRequest('Verify sign-in and work email first.');
        try { await mail.invite(person); } catch { return send(response,502,{error:'The mail gateway did not confirm acceptance.'}); }
        return send(response,200,{accepted:true});
      }
      if (type === 'staff-access' && method === 'PUT') {
        if ((!admin && !grant.grants.includes('directory')) || organization.removed) return send(response, 403, {error: 'Organization admin access is required.'});
        const data = await jsonBody(request, 4096);
        if (data.revision !== revision) throw new Conflict('Records changed since this page loaded. Reload before saving.');
        const staff = organization.staff.find((item) => item.id === id);
        if (!staff || typeof data.enabled !== 'boolean') throw new BadRequest('Select an existing staff member and sign-in status.');
        if (!access.owner && protectedAccount(staff)) return send(response,403,{error:'Protected owner account.'});
        if (!admin && (!ordinary(staff) || !staff.entra || staff.id === grant.staffId)) {
          return send(response,403,{error:'IT access is limited to linked staff and partners.'});
        }
        if (data.enabled && (!staff.entra || staff.entra.tenantId.toLowerCase() !== organization.entraSettings?.tenantId?.toLowerCase())) {
          throw new BadRequest('Link the staff member to an account in this organization’s Entra tenant first.');
        }
        staff.entraVerified = data.enabled;
        return send(response, 200, {revision: await storage.write(stateKey, encode(state), revision), verified: staff.entraVerified});
      }
      if (type === 'files') {
        if (method === 'PUT' && grant.grants.includes('publish') && !organization.removed) {
          if (organization.docs.some((item) => item.id === id)) throw new Conflict('Published file versions cannot be overwritten.');
          const bytes = await body(request, fileLimit);
          if (!bytes.length) throw new BadRequest('Choose a nonempty file.');
          await storage.write(fileKey(orgId, id), bytes, null);
          return send(response, 204);
        }
        if (method === 'GET' && organization.docs.some((item) => item.id === id) &&
          (grant.grants.includes('publish') || (grant.staffId && organization.assignments.some((item) => item.doc === id && item.staff === grant.staffId)))) {
          const file = await storage.read(fileKey(orgId, id));
          if (file) return send(response, 200, file.bytes, {'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment'});
        }
        return send(response, 404, {error: 'Attachment not found.'});
      }
      if (type === 'responses' && method === 'POST' && grant.staffId) {
        const input = await jsonBody(request, 8192);
        const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
        let snapshot = {state, revision};
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const currentGrant = accessFor(snapshot.state, identity, ownerIdentity).memberships[orgId];
          if (!currentGrant?.staffId) return send(response, 403, {error: 'Staff access is required.'});
          const currentOrg = snapshot.state.organizations.find((item) => item.id === orgId);
          if (!currentOrg.assignments.some(a=>a.staff===currentGrant.staffId && a.doc===id)) return send(response,403,{error:"No personal assignment."});
          const record = recordResponse(currentOrg, currentGrant.staffId, id, input.action, reason, Date.now());
          if (!record) return send(response, 404, {error: 'No active assignment for this item.'});
          try {
            const next = await storage.write(stateKey, encode(snapshot.state), snapshot.revision);
            return send(response, 200, {revision: next, record});
          } catch (error) {
            if (!(error instanceof Conflict) || attempt === 3) throw error;
            snapshot = await latest(storage);
          }
        }
      }
      return send(response, 403, {error: 'Your role cannot perform this action.'});
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof BadRequest || error instanceof Conflict) {
        return send(response, error instanceof Conflict ? 409 : 400, {error: error.message});
      }
      // Keep identities, document text, and credentials out of hosting logs.
      console.error('Application request failed:', error.name);
      return send(response, 500, {error: 'The application could not complete this request.'});
    }
  };
}

async function start() {
  const env = process.env;
  const port = Number(env.PORT || 8080);
  let handler;
  createServer((request, response) => {
    if (handler) return handler(request, response);
    if (request.url === '/health') return send(response, 200, {status: 'setup-required'});
    return send(response, 200, '<!doctype html><html lang="en"><meta charset="utf-8"><title>Staff Acknowledgments setup</title><h1>Staff Acknowledgments setup</h1><p>Configure MySQL and Microsoft Entra in GoDaddy using the included deployment guide, then restart the app.</p></html>',
      {'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"});
  }).listen(port, '0.0.0.0');
  try {
    if (!directoryId(env.OWNER_TENANT_ID) || !directoryId(env.OWNER_OBJECT_ID)) throw new Error('Set both owner Entra IDs.');
    const [{entraAuthentication}, {mysqlStorage}] = await Promise.all([import('./auth.js'), import('./mysql-storage.js')]);
    const auth = entraAuthentication(env);
    const storage = await mysqlStorage(env);
    const ownerIdentity = {tenantId: env.OWNER_TENANT_ID.toLowerCase(), objectId: env.OWNER_OBJECT_ID.toLowerCase()};
    const mail = env.ACK_EMAIL_ENABLED === 'false' ? null : notifications({storage,origin:new URL(env.APP_ORIGIN).origin});
    mail?.start();
    handler = createApplication({storage, mail, identify: auth.identify, authRoute: auth.route, ownerIdentity});
  } catch (error) {
    console.error('GoDaddy startup configuration is incomplete:', error.code || error.name);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await start();
