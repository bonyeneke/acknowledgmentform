import assert from 'node:assert/strict';
import {test} from 'node:test';
import {entraAuthentication} from '../auth.js';

const tenantId = '10000000-0000-4000-8000-000000000000';
const objectId = '20000000-0000-4000-8000-000000000000';
const env = {
  APP_ORIGIN: 'https://acknowledgments.example.test', ENTRA_CLIENT_ID: '30000000-0000-4000-8000-000000000000',
  ENTRA_CLIENT_SECRET: 'synthetic-test-only', OWNER_TENANT_ID: tenantId, SESSION_KEY: 'a1'.repeat(32)
};
const fakeClient = {
  discovery: async (issuer) => issuer,
  ClientSecretPost: () => undefined,
  enableNonRepudiationChecks() {},
  randomPKCECodeVerifier: () => 'verifier',
  randomState: () => 'state',
  randomNonce: () => 'nonce',
  calculatePKCECodeChallenge: async () => 'challenge',
  buildAuthorizationUrl(issuer, parameters) {
    assert.equal(issuer.pathname, '/' + tenantId + '/v2.0');
    assert.equal(parameters.code_challenge_method, 'S256');
    return new URL('https://login.microsoftonline.com/authorize?' + new URLSearchParams(parameters));
  },
  async authorizationCodeGrant(_configuration, callback, checks) {
    assert.equal(callback.origin, env.APP_ORIGIN);
    assert.deepEqual(checks, {expectedState: 'state', expectedNonce: 'nonce', pkceCodeVerifier: 'verifier'});
    if (callback.searchParams.get('state') !== checks.expectedState) throw new Error('Wrong state');
    return {claims: () => ({tid: tenantId, oid: objectId})};
  }
};

test('Entra login validates state, issues protected cookies, and restricts logout origin', async () => {
  const auth = entraAuthentication(env, fakeClient);
  async function call(path, headers = {}, method = 'GET') {
    const result = {};
    await auth.route({method, headers}, {writeHead(status, headers) { Object.assign(result, {status, headers}); }, end() {}},
      new URL(path, env.APP_ORIGIN));
    return result;
  }
  const login = await call('/auth/login');
  assert.equal(login.status, 303);
  const transaction = login.headers['Set-Cookie'][0];
  assert.match(transaction, /Secure; HttpOnly; SameSite=Lax/);
  const cookie = transaction.split(';')[0];
  const rejected = await call('/auth/callback?code=example&state=wrong', {cookie});
  assert.equal(rejected.headers.Location, '/auth/failed');
  const loggedIn = await call('/auth/callback?code=example&state=state', {cookie});
  assert.equal(loggedIn.headers.Location, '/');
  const session = loggedIn.headers['Set-Cookie'][1].split(';')[0];
  const {issued,...identity}=auth.identify({headers:{cookie:session}});
  assert.ok(issued>0);
  assert.deepEqual(identity,{tenantId,objectId});
  const split = session.indexOf('=') + 1;
  const tampered = session.slice(0, split) + (session[split] === 'a' ? 'b' : 'a') + session.slice(split + 1);
  assert.equal(auth.identify({headers: {cookie: tampered}}), null);
  assert.equal((await call('/auth/logout', {origin: 'https://another.example.test'}, 'POST')).status, 403);
  assert.match((await call('/auth/logout', {origin: env.APP_ORIGIN}, 'POST')).headers['Set-Cookie'][0], /Max-Age=0/);
});
