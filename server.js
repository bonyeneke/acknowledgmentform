import {requirements} from './governance.js';
import {checkNames} from './domains.js';
import {dashboard,update,guardMemberships,independent} from './platform.js';
import {change,cleanOrganizations,control,overview,protect,protectOwners} from './lifecycle.js';
import {changes,log,evidence,delegated,purge} from './audit.js';
import {invitations} from './invitations.js';
import {ordinary} from './public/roles.js';
import {hybrid} from './hybrid.js';
import {enabled,method as signInMethod,methods,local,policy} from './public/methods.js';
import {gateway,notifications} from './notifications.js';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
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
    for (const person of organization.staff){person.entraVerified=false;if(local(person))person.localId=randomUUID()}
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

// Older roster entries and deliberately disabled accounts share the same sign-in flag.
function pendingLocalStaff(state,org){
 const pending=new Set();
 for(const event of state.audit?.['o'+org.id]||[]){
  if(!['Staff created','Staff updated','Sign-in access'].includes(event.action))continue;
  const [id,delta]=JSON.parse(event.change);
  if(event.action==='Staff created'&&!delta.entraVerified?.[1])pending.add(id);
  else if(event.action==='Sign-in access'||delta.entraVerified||delta.email||delta.signIn||delta.entra)pending.delete(id);
 }
 return pending;
}

export function createApplication({storage, mail, identify, authRoute, ownerIdentity, security, domainLookup, migrateLimit = 128 * megabyte}) {
  const activation=mail?.activation||invitations({storage});
  return async (request, response) => {
    try {
      const url = new URL(request.url, 'http://application.invalid');
      const pathname = url.pathname;
      const method = request.method;
      const link=pathname.match(/^\/activate\/([a-z0-9-]+)\/([a-f0-9]{64})$/i);
      if(method==='GET'&&link){
        const org=(await latest(storage)).state.organizations.find(o=>o.id===link[1]&&!o.removed);
        const tenant=org&&await activation.open(org,link[2]);
        if(!tenant)return send(response,410,'This invitation is unavailable. Sign in directly or request a new invitation.');
        if(tenant.method)return send(response,303,undefined,{Location:'/signin.html?org='+encodeURIComponent(org.id)+'&method='+tenant.method});
        return send(response,303,undefined,{Location:'/auth/login?tenant='+encodeURIComponent(tenant)});
      }
      if (method === 'GET' && pathname === '/health') return send(response, 200, {status: 'up'});
      if(pathname==='/auth/options')return send(response,200,{entra:security?.hasEntra??true});
      if(pathname.startsWith('/auth/')&&security)return await security.route(request,response,url,jsonBody,(...args)=>send(response,...args));
      if (pathname.startsWith('/auth/') && authRoute) return await authRoute(request, response, url);
      if (method === 'GET' && (pathname === '/' || ['/signin.html','/register.html','/workspaces.html'].includes(pathname) || publicAsset.test(pathname))) {
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        return send(response, 200, await readFile(resolve(publicRoot, file)), {
          ...(['index.html','workspaces.html'].includes(file)?{'Referrer-Policy':'same-origin'}:{}),
          'Content-Type': contentTypes[extname(file)] || 'text/plain; charset=utf-8',
          'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; worker-src 'self' blob:; font-src 'self' blob: data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'"
        });
      }
      if (!pathname.startsWith('/api/')) return send(response, 404, {error: 'Not found.'});
      const identity = await identify(request);
      if (!identity) return send(response, 401, {error: 'Sign-in is required.'});
      if (method !== 'GET' && request.headers['x-acknowledgment-request'] !== '1') {
        return send(response, 403, {error: 'Use the signed-in application to make changes.'});
      }
      const {state, revision} = await latest(storage);
      const access = accessFor(state, identity, ownerIdentity);
      if (!access.owner && !independent(identity) && !Object.keys(access.memberships).length) return send(response, 403, {error: 'Your account is not enabled for this organisation or method.'});

      if(security&&!identity.mfa&&(identity.personalMfa||requirements(state,access,identity).length))
        return send(response,428,{error:'Authenticator verification required.'});
      const isSelf=(g,p)=>p&&(p.id===g?.staffId||!!(identity.email&&identity.email.toLowerCase()===p.email?.toLowerCase()));
      if(method==='GET'&&(pathname==='/api/session'||pathname==='/api/workspaces')){
        for(const org of state.organizations){
          const g=access.memberships[org.id];
          if(!g||org.removed||!identity.issued)continue;
          const p=org.staff.find(x=>x.id===g.staffId);
          if(p)await activation.login(org,p,identity.issued,identity.local?methods[identity.provider]:'Microsoft Entra ID',identity.mfa===true);
        }
      }
      if(pathname==='/api/workspaces'){
        if(method==='GET')return send(response,200,{revision,...dashboard(state,identity,access)});
        if(method==='POST'){
          const result=await update({state,revision,identity,security,storage,lookup:domainLookup,input:await jsonBody(request,131072),access});
          if(result)return send(response,200,result);
          return send(response,200,{ok:true});
        }
      }
      if(method==='POST'&&pathname==='/api/admin/lifecycle'){
        if(!access.owner||!identity.mfa||!security)return send(response,403,{error:'Platform owner verification required.'});
        const result=await change({state,revision,identity,security,storage,input:await jsonBody(request,131072),access});
        return send(response,200,result||{ok:true});
      }
      const routeAudit=pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/evidence$/i);
      if(routeAudit&&method==='POST'){
        const o=state.organizations.find(o=>o.id===routeAudit[1]&&!o.removed),g=o&&access.memberships[o.id];
        if(!g)return send(response,403,{error:'Evidence unavailable.'});
        return await evidence({state,revision,o,g,id:identity,storage,input:await jsonBody(request,8192),mail,activation,
          send:(code,payload)=>send(response,code,payload,Buffer.isBuffer(payload)?{'Content-Type':'application/octet-stream','Content-Disposition':'attachment'}:{})});
      }
      if (method === 'GET' && pathname === '/api/session') {
        for(const org of state.organizations){
          const g=access.memberships[org.id];
          if(g&&delegated(state,org,g))g.grants.push('evidence');
        }
        return send(response, 200, {revision, hasEntra:security?.hasEntra??true, provider:identity.provider||"entra",org:identity.org,tenantId:identity.tenantId, ...(identity.fresh?{fresh:identity.fresh}:{}), personal:independent(identity),...access,...(access.owner?{directory:overview(state)}:{}), organizations: projectState(state, access, ownerIdentity)});
      }
      if (method === 'PUT' && pathname === '/api/admin/organizations') {
        if (!access.owner && !Object.values(access.memberships).some(g => g.grants.includes('directory') || g.grants.includes('publish'))) {
          return send(response, 403, {error: 'Organization admin access is required.'});
        }
        const input = await jsonBody(request);
        if (input.revision !== revision) throw new Conflict('Records changed since this page loaded. Reload before saving.');
        protect(state,input.organizations,access);
        const organizations = mergeAdminChanges(state.organizations, input.organizations, access, ownerIdentity);
        if(input.invite){
          const {org,id,sendEmail=true}=input.invite;
          if(typeof sendEmail!=='boolean')throw new BadRequest('Choose whether to send an invitation.');
          const before=state.organizations.find(o=>o.id===org);
          const o=organizations.find(x=>x.id===org);
          const p=o?.staff.find(x=>x.id===id);
          const grant=access.memberships[org];
          if(!before||!p||before.staff.some(x=>x.id===id)||!grant?.grants.includes('directory')||
             (!['admin','owner'].includes(grant.role)&&!ordinary(p))||control(state,org).departed?.['u'+id])
            throw new BadRequest('Only new staff can be invited when saving.');
          p.entraVerified=true;
          if((sendEmail&&!mail?.activation)||!enabled(p,o)||!/^([^\s@,;<>]+)@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(p.email||''))
            throw new BadRequest('Check email service, work address and sign-in settings before inviting.');
          if(sendEmail&&isSelf(grant,p))throw new BadRequest('You cannot invite yourself.');
          p.initialInvite=sendEmail;
        }
        protectOwners(state,organizations);
        checkNames(state,organizations);
        guardMemberships(state,organizations);
        const old = new Set(state.organizations.flatMap((organization) => organization.docs.map((document) => fileKey(organization.id, document.id))));
        for (const organization of organizations) {
          for (const document of organization.docs) {
            const key = fileKey(organization.id, document.id);
            if (needsFile(document) && !old.has(key) && !await storage.read(key)) throw new BadRequest('An uploaded attachment is missing.');
          }
        }
        const next = await storage.write(stateKey, encode(await changes(state,organizations,identity,storage)), revision);
        void mail?.tick();
        return send(response, 200, {revision:next});
      }

      if (method === 'POST' && pathname === '/api/admin/migration') {
        if (!access.owner) return send(response, 403, {error: 'Only the Platform Owner can import a migration backup.'});
        if (state.organizations.length||state.retired) throw new Conflict('Migration import is available only before creating organization records.');
        const input = await jsonBody(request, migrateLimit);
        const organizations = decodeBackup(input);
        checkNames(state,organizations);
        for (const item of input.attachments) {
          const key = fileKey(item.organizationId, item.documentId);
          const bytes = Buffer.from(item.base64, 'base64');
          const existing = await storage.read(key);
          if (existing) {
            if (!existing.bytes.equals(bytes)) throw new Conflict('A different attachment already occupies a migration file ID.');
          } else await storage.write(key, bytes, null);
        }
        const next = await storage.write(stateKey, encode(await changes(state,organizations,identity,storage,true)), revision);
        return send(response, 200, {revision: next, organizations: organizations.length, staff: organizations.reduce((count, item) => count + item.staff.length, 0)});
      }

      const activeRoute=pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/activation$/i);
      if(activeRoute&&['GET','POST'].includes(method)){
        const org=state.organizations.find(o=>o.id===activeRoute[1]&&!o.removed);
        const grant=org&&access.memberships[org.id];
        if(!grant||!(grant.grants.includes('directory')||method==='GET'&&grant.grants.includes('reports')))return send(response,403,{error:'Insufficient permissions.'});
        const input=method==='POST'?await jsonBody(request):null;
        const book=await activation.manage(org,grant,input,ownerIdentity,identity);
        if(method==='GET'&&grant.grants.includes('directory')){
          const pending=pendingLocalStaff(state,org);
          for(const p of org.staff){
            const row=book.rows[p.id];
            if(row&&pending.has(p.id)&&local(p)&&!p.entraVerified&&!row.first&&!row.sent&&
               !control(state,org.id).departed?.['u'+p.id]&&enabled({...p,entraVerified:true},org))
              row.pendingInvitation=true;
          }
        }
        return send(response,200,book);
      }
      const inbox = pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/notifications$/i);
      if (inbox && ['GET','POST'].includes(method)) {
        const id = inbox[1];
        if (!access.memberships[id]?.grants.includes('notify')) return send(response,403,{error:'Admin access required.'});
        if (!mail) return send(response,503,{error:'Email service is disabled.'});
        const result = method === 'POST' ? await mail.run(id,true) : {};
        return send(response,200,{...result,checked:await mail.checked?.(id),log:await mail.history(id)});
      }
      const route = pathname.match(/^\/api\/organizations\/([a-z0-9-]+)\/(files|reviews|responses|staff-access|invite)\/([a-z0-9-]+)$/i);
      if (!route || !localId(route[1]) || !localId(route[3])) return send(response, 404, {error: 'Not found.'});
      const [, orgId, type, id] = route;
      const grant = access.memberships[orgId];
      if (!grant) return send(response, 404, {error: 'Organization not found.'});
      const organization = state.organizations.find((item) => item.id === orgId);
      const admin = grant.role === 'admin' || grant.role === 'owner';
      const protectedAccount = person => person?.entra?.tenantId?.toLowerCase()===ownerIdentity.tenantId && person?.entra?.objectId?.toLowerCase()===ownerIdentity.objectId;
      if (type==='invite' && method==='POST') {
        const person=organization.staff.find(p=>p.id===id);
        if (!grant.grants.includes('directory') || organization.removed || !person || isSelf(grant,person) ||
          (!admin && !ordinary(person)) || (!access.owner && protectedAccount(person))) return send(response,403,{error:'Invitation unavailable.'});
        if(!mail) return send(response,503,{error:'Email service is disabled.'});
        if(!enabled(person,organization) ||
          !person.email || /[,;<>]/.test(person.email)) throw new BadRequest('Verify sign-in and work email first.');
        const result=await activation.manage(organization,grant,{ids:[id]},ownerIdentity,identity);
        return send(response,200,{queued:result.count});
      }
      if (type === 'staff-access' && method === 'PUT') {
        if ((!admin && !grant.grants.includes('directory')) || organization.removed) return send(response, 403, {error: 'Organization admin access is required.'});
        const data = await jsonBody(request, 4096);
        if (data.revision !== revision) throw new Conflict('Records changed since this page loaded. Reload before saving.');
        const staff = organization.staff.find((item) => item.id === id);
        if (!staff || typeof data.enabled !== 'boolean') throw new BadRequest('Select an existing staff member and sign-in status.');
        if(control(state,orgId).departed?.['u'+id]&&data.enabled)throw new BadRequest('A departed member must request access again.');
        if(control(state,orgId).successor===id&&!data.enabled)throw new BadRequest('The organization owner must remain enabled.');
        if (!access.owner && protectedAccount(staff)) return send(response,403,{error:'Protected owner account.'});
        if (!admin && (!ordinary(staff) || (!staff.entra&&!local(staff)) || staff.id === grant.staffId)) {
          return send(response,403,{error:'IT access is limited to linked staff and partners.'});
        }
        if(data.enabled&&(!policy(organization).includes(signInMethod(staff))||local(staff)&&(!staff.localId||!staff.email)))throw new BadRequest('Check the organisation sign-in policy and staff account.');
        if (data.enabled && !local(staff) && (!staff.entra || staff.entra.tenantId.toLowerCase() !== organization.entraSettings?.tenantId?.toLowerCase())) {
          throw new BadRequest('Link the staff member to an account in this organization’s Entra tenant first.');
        }
        if(data.invite===true){
          if(isSelf(grant,staff)||!data.enabled||staff.entraVerified||!mail?.activation||!enabled({...staff,entraVerified:true},organization)||
             !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(staff.email||''))
            throw new BadRequest('Check staff status, email and sign-in settings before inviting.');
          log(state,organization,identity,'Staff invitation requested',JSON.stringify([id]));
        }
        log(state,organization,identity,'Sign-in access',JSON.stringify([id,staff.entraVerified,data.enabled]));
        if(local(staff)&&!data.enabled)await security?.revoke(organization,staff);
        if(data.enabled&&!staff.entraVerified&&data.invite===false)staff.initialInvite=false;
        staff.entraVerified = data.enabled;
        const saved={revision:await storage.write(stateKey,encode(state),revision),verified:staff.entraVerified};
        if(data.invite===true){
          try{
            const result=await activation.manage(organization,grant,{ids:[id]},ownerIdentity,identity);
            const row=result.rows[id];
            saved.invitation=row?.first?'Already activated':row?.queued?'Invitation queued':'Check Invitations for status';
            void mail.tick?.();
          }catch{saved.invitation='Could not confirm queueing. Check Invitations before retrying'}
        }
        return send(response,200,saved);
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
      if(type==='reviews' && method==='POST'){
        const {staff,note,at}=await jsonBody(request,4096);
        const a=organization.assignments.find(x=>x.doc===id&&x.staff===staff);
        const person=organization.staff.find(p=>p.id===staff);
        if(!a?.declinedAt||a.declinedAt!==at||a.review?.at===at||organization.removed||
         (!admin&&!(grant.roles.includes('compliance')&&person.officer===grant.staffId))||staff===grant.staffId)
           return send(response,403,{error:'Review unavailable.'});
        if(typeof note!=='string'||!note.trim()||note.length>500)throw new BadRequest('Enter a review note.');
        a.review={at,note:note.trim(),by:grant.staffId||grant.role,time:Date.now()};
        (a.reviews||=[]).push(a.review);
        log(state,organization,identity,'Review recorded',JSON.stringify([staff,id,a.review.time]));
        return send(response,200,{revision:await storage.write(stateKey,encode(state),revision),record:a});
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
          const record = recordResponse(currentOrg, currentGrant.staffId, id, input.action, reason, Date.now(), input, identity.fresh);
          if(record){
            record.provider=identity.local?methods[identity.provider]:'Microsoft Entra ID';record.account=identity.objectId;
            log(snapshot.state,currentOrg,identity,'Response',JSON.stringify([currentGrant.staffId,id,input.action]));
          }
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
    return send(response, 200, '<!doctype html><html lang="en"><meta charset="utf-8"><title>Staff Acknowledgments setup</title><h1>Staff Acknowledgments setup</h1><p>Configure MySQL and the owner sign-in method in GoDaddy using the included deployment guide, then restart the app.</p></html>',
      {'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"});
  }).listen(port, '0.0.0.0');
  try {
    const standalone=env.OWNER_MODE==='local';
    if(standalone&&(!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(env.LOCAL_OWNER_EMAIL||'')||env.ACK_EMAIL_ENABLED==='false'))throw Error('Set LOCAL_OWNER_EMAIL and enable mail.');
    if(!standalone&&(!directoryId(env.OWNER_TENANT_ID)||!directoryId(env.OWNER_OBJECT_ID)))throw Error('Set both owner Entra IDs.');
    const {mysqlStorage}=await import('./mysql-storage.js');
    const storage=await mysqlStorage(env);
    let entra;
    if(!standalone||env.ENTRA_CLIENT_ID){
      const {entraAuthentication}=await import('./auth.js');
      entra=entraAuthentication(env,await import('openid-client'));
    }
    const ownerIdentity=standalone?{tenantId:'local-owner',objectId:'reserved'}:{tenantId:env.OWNER_TENANT_ID.toLowerCase(),objectId:env.OWNER_OBJECT_ID.toLowerCase()};
    const mail=env.ACK_EMAIL_ENABLED==='false'?null:notifications({storage,origin:new URL(env.APP_ORIGIN).origin});
    const security=hybrid({env:{...env,LOCAL_OWNER_EMAIL:standalone?env.LOCAL_OWNER_EMAIL:undefined},storage,deliver:mail?gateway:null,entra});
    await security.verifyStorage();
    const retire=()=>cleanOrganizations(storage,security).catch(()=>console.error('Organization cleanup deferred'));
    void retire();setInterval(retire,3600000).unref();
    mail?.start();
    const clean=()=>purge(storage).catch(()=>console.error('Evidence cleanup deferred'));
    void clean();setInterval(clean,3600000).unref();
    handler = createApplication({storage, mail, identify:security.identify,security,ownerIdentity});
  } catch (error) {
    console.error('GoDaddy startup configuration is incomplete:', error.code || error.name);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await start();
