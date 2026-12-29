import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {directoryId} from './records.js';

const sessionCookie = '__Host-ack-session';
const loginCookie = '__Host-ack-login';
const sessionLifetime = 8 * 3600;
const loginLifetime = 10 * 60;

function cookie(request, name) {
  for (const value of (request.headers.cookie || '').split(';')) {
    const part = value.trim();
    if (part.startsWith(name + '=')) return part.slice(name.length + 1);
  }
}

function setCookie(name, value, maxAge) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge;
}

function seal(key, purpose, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
}

function unseal(key, purpose, value) {
  if (!value || value.length > 4096) return null;
  try {
    const packed = Buffer.from(value, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(packed.subarray(12, 28));
    const record = JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]));
    return record.expires > Date.now() ? record : null;
  } catch {
    return null;
  }
}

function redirect(response, location, cookies = []) {
  response.writeHead(303, {Location: location, 'Set-Cookie': cookies, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'});
  response.end();
}

function page(response, status, content) {
  response.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'Referrer-Policy': 'no-referrer'});
  response.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Staff Acknowledgments</title><link rel="stylesheet" href="/styles.css"><main><div class="panel section-head">' + content + '</div></main></html>');
}

export function entraAuthentication(env, client) {
  const origin = new URL(env.APP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || origin.username || origin.password) throw new Error('APP_ORIGIN must be the final HTTPS origin.');
  if (!directoryId(env.ENTRA_CLIENT_ID) || !env.ENTRA_CLIENT_SECRET || !/^[0-9a-f]{64}$/i.test(env.SESSION_KEY || '')) throw new Error('Entra client credentials and a 32-byte hex SESSION_KEY are required.');
  const tenantIds = [...new Set((env.ENTRA_ALLOWED_TENANTS || env.OWNER_TENANT_ID || '').split(',').map((value) => value.trim().toLowerCase()))];
  if (!tenantIds.length || !tenantIds.every(directoryId) || !tenantIds.includes(env.OWNER_TENANT_ID?.toLowerCase())) throw new Error('Configure allowed Entra tenant IDs, including the owner tenant.');
  const allowed = new Set(tenantIds);
  const key = Buffer.from(env.SESSION_KEY, 'hex');
  const callback = new URL('/auth/callback', origin);
  const configurations = new Map();
  function configuration(tenant) {
    if (!configurations.has(tenant)) {
      const issuer = new URL('https://login.microsoftonline.com/' + tenant + '/v2.0');
      configurations.set(tenant, client.discovery(issuer, env.ENTRA_CLIENT_ID, env.ENTRA_CLIENT_SECRET,
        client.ClientSecretPost(env.ENTRA_CLIENT_SECRET), {execute: [client.enableNonRepudiationChecks], timeout: 15})
        .catch((error) => { configurations.delete(tenant); throw error; }));
    }
    return configurations.get(tenant);
  }
  return {
    identify(request) {
      const session = unseal(key, sessionCookie, cookie(request, sessionCookie));
      if (!session || !allowed.has(session.tenantId) || !directoryId(session.objectId)) return null;
      return {tenantId: session.tenantId, objectId: session.objectId,issued:session.issued,...(session.fresh?{fresh:session.fresh}:{})};
    },
    async route(request, response, url) {
      if (url.pathname === '/auth/logout' && request.method === 'POST') {
        if (request.headers.origin !== origin.origin) return page(response, 403, '<h1>Sign out could not be completed</h1>');
        return redirect(response, '/', [setCookie(sessionCookie, '', 0), setCookie(loginCookie, '', 0)]);
      }
      if (url.pathname === '/auth/login' && request.method === 'GET') {
        const choice = url.searchParams.get('tenant');
        if (!choice && tenantIds.length > 1) {
          const options = tenantIds.map((tenant) => '<option value="' + tenant + '">' + tenant + '</option>').join('');
          return page(response, 200, '<h1>Sign in with Microsoft</h1><form method="get" action="/auth/login"><label>Organization directory<select name="tenant">' + options + '</select></label><button class="primary">Continue</button></form>');
        }
        const tenant = choice || tenantIds[0];
        if (!allowed.has(tenant)) return page(response, 403, '<h1>This directory is unavailable</h1>');
        const config = await configuration(tenant);
        const verifier = client.randomPKCECodeVerifier();
        const state = client.randomState();
        const nonce = client.randomNonce();
        const target = client.buildAuthorizationUrl(config, {
          ...(url.searchParams.has('verify')?{prompt:'login'}:{}),redirect_uri: callback.href, scope: 'openid profile', response_type: 'code',
          code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256', state, nonce
        });
        return redirect(response, target.href, [setCookie(loginCookie,
          seal(key, loginCookie, {verify:url.searchParams.has('verify'),tenant, verifier, state, nonce, expires: Date.now() + loginLifetime * 1000}), loginLifetime)]);
      }
      if (url.pathname === '/auth/callback' && request.method === 'GET') {
        const login = unseal(key, loginCookie, cookie(request, loginCookie));
        const clearLogin = setCookie(loginCookie, '', 0);
        if (!login || !allowed.has(login.tenant)) return redirect(response, '/auth/failed', [clearLogin]);
        try {
          const incoming = new URL(callback);
          incoming.search = url.search;
          const tokens = await client.authorizationCodeGrant(await configuration(login.tenant), incoming, {
            expectedState: login.state, expectedNonce: login.nonce, pkceCodeVerifier: login.verifier
          });
          const claims = tokens.claims();
          if (!directoryId(claims?.tid) || claims.tid.toLowerCase() !== login.tenant || !directoryId(claims.oid)) throw new Error('Invalid tenant or user identity.');
          const session = {issued:Date.now(),...(login.verify?{fresh:Date.now()}:{}),tenantId: login.tenant, objectId: claims.oid.toLowerCase(), expires: Date.now() + sessionLifetime * 1000};
          return redirect(response, '/', [clearLogin, setCookie(sessionCookie, seal(key, sessionCookie, session), sessionLifetime)]);
        } catch {
          return redirect(response, '/auth/failed', [clearLogin]);
        }
      }
      return page(response, 401, '<h1>Microsoft sign-in could not be completed</h1><p><a href="/auth/login">Try signing in again</a></p>');
    }
  };
}

export {seal,unseal,cookie,setCookie,sessionCookie,redirect};
