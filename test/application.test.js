import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createApplication} from '../server.js';
import {notifications} from '../notifications.js';
import {testStorage} from '../storage.js';

const tenant = '10000000-0000-4000-8000-000000000000';
const otherTenant = '20000000-0000-4000-8000-000000000000';
const users = ['owner', 'staff', 'viewer', 'admin', 'other'].map((name, index) => [name, {
  tenantId: name === 'other' ? otherTenant : tenant, objectId: '30000000-0000-4000-8000-00000000000' + index
}]);
const identities = Object.fromEntries(users);
const groupId = '40000000-0000-4000-8000-000000000000';
const due = Date.now() + 86400000;
const file = Buffer.from('test attachment');

test('migration, scoped reads, permissions, and response history', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'acknowledgment-'));
  const storage = testStorage(directory);
  const handler = createApplication({
    storage, mail:notifications({storage, origin:'https://example.org',deliver:async ()=>'test'}), identify: (request) => identities[request.headers['x-test-user']], ownerIdentity: identities.owner
  });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, {recursive: true, force: true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (who, path, method = 'GET', input) => fetch(origin + '/api' + path, {
    method, headers: {'X-Test-User': who, 'X-Acknowledgment-Request': '1', 'Content-Type': 'application/json'},
    body: input === undefined ? undefined : JSON.stringify(input)
  });
  const session = async (who) => (await request(who, '/session')).json();
  assert.equal((await request('anonymous', '/session')).status, 401);

  const backup = {
    format: 'staff-acknowledgments-browser-backup', version: 1, missingFiles: [],
    organizations: [
      {id: 'one', name: 'One', entraSettings: {tenantId: tenant, groupId}, log: [],
        staff: ['staff', 'viewer', 'admin'].map((id) => ({id, name: id, entra: identities[id], entraVerified: true, accessRole: id === 'viewer' ? 'reports' : id})),
        docs: [{id: 'packet', title: 'Packet', version: '1', kind: 'attachment', filename: 'packet.txt'}],
        assignments: [{staff: 'staff', doc: 'packet', due, acknowledgedAt: 1000, agreedAt: 2000, agreementHistory: [{at: 1500, response: 'Declined', reason: 'Old reason'}]},
          {staff: 'admin', doc: 'packet', due}]},
      {id: 'two', name: 'Two', entraSettings: {tenantId: otherTenant, groupId}, log: [],
        staff: [{id: 'other', name: 'Other', entra: identities.other}],
        docs: [{id: 'statement', title: 'Statement', version: '1', kind: 'statement', statement: 'Private text'}],
        assignments: [{staff: 'other', doc: 'statement', due}]}
    ],
    attachments: [{organizationId: 'one', documentId: 'packet', size: file.length,
      sha256: createHash('sha256').update(file).digest('hex'), base64: file.toString('base64')}]
  };
  assert.equal((await request('owner', '/admin/migration', 'POST', backup)).status, 200);
  assert.equal((await request('owner', '/admin/migration', 'POST', backup)).status, 409);
  assert.equal((await request('staff', '/session')).status, 403);
  for (const [org, user] of [['one', 'staff'], ['one', 'viewer'], ['one', 'admin'], ['two', 'other']]) {
    const admin = await session('owner');
    assert.equal((await request('owner', '/organizations/' + org + '/staff-access/' + user, 'PUT', {enabled: true, revision: admin.revision})).status, 200);
  }

  const inbox = '/organizations/one/notifications';
  assert.equal((await request('staff',inbox,'POST')).status,403);
  assert.equal((await request('viewer',inbox)).status,403);
  assert.equal((await request('admin','/organizations/two/notifications')).status,403);
  assert.equal((await request('admin',inbox)).status,200);
  const check = await (await request('owner',inbox,'POST')).json();
  assert.equal(check.failed,1);
  assert.match(check.log[0].message,/Missing email/);
  const staff = await session('staff');
  assert.equal(staff.organizations.length, 1);
  assert.deepEqual(staff.organizations[0].staff.map((person) => person.id), ['staff']);
  assert.equal(staff.organizations[0].assignments[0].agreedAt, 2000);
  assert.equal(staff.organizations[0].assignments[0].agreementHistory[0].reason, 'Old reason');
  assert.deepEqual(Buffer.from(await (await request('staff', '/organizations/one/files/packet')).arrayBuffer()), file);
  assert.equal((await request('staff', '/organizations/two/files/statement')).status, 404);
  assert.equal((await request('viewer', '/organizations/one/responses/packet', 'POST', {action: 'agree'})).status, 403);
  assert.equal((await request('staff', '/organizations/two/responses/statement', 'POST', {action: 'agree'})).status, 404);
  assert.equal((await request('viewer', '/admin/organizations', 'PUT', {revision: staff.revision, organizations: []})).status, 403);
  assert.equal((await request('staff', '/organizations/one/responses/packet', 'POST', {action: 'decline', reason: ''})).status, 400);

  const changed = await (await request('staff', '/organizations/one/responses/packet', 'POST', {action: 'decline', reason: 'Follow up'})).json();
  assert.equal(changed.record.acknowledgedAt, 1000);
  assert.equal(changed.record.agreementHistory.at(-1).at, 2000);
  const admin = await session('admin');
  assert.equal(admin.organizations.length, 1);
  assert.match(admin.organizations[0].log[0].message, /outreach/);
  admin.organizations[0].assignments[0].acknowledgedAt = 1;
  delete admin.organizations[0].assignments[0].declinedAt;
  assert.equal((await request('admin', '/admin/organizations', 'PUT', admin)).status, 200);
  const refreshed = await session('staff');
  assert.equal(refreshed.organizations[0].assignments[0].acknowledgedAt, 1000);
  assert.equal(refreshed.organizations[0].assignments[0].declineReason, 'Follow up');
  assert.equal((await request('admin', '/admin/organizations', 'PUT', admin)).status, 409);
  const latest = await session('admin');
  latest.organizations.push(backup.organizations[1]);
  assert.equal((await request('admin', '/admin/organizations', 'PUT', latest)).status, 400);

  async function setRole(id,role) {
    const updated = await session('owner');
    updated.organizations[0].staff.find(person=>person.id===id).accessRole=role;
    assert.equal((await request('owner','/admin/organizations','PUT',updated)).status,200);
  }
  await setRole('staff','partner');
  const partner = await session('staff');
  assert.equal(partner.organizations[0].assignments.length,1);
  assert.equal((await request('staff','/organizations/one/files/packet')).status,200);
  assert.equal((await request('staff','/organizations/one/responses/packet','POST',{action:'agree'})).status,200);
  await setRole('viewer','it');
  const it = await session('viewer');
  assert.deepEqual(it.organizations[0].staff.map(p=>p.id),['staff']);
  assert.deepEqual(it.organizations[0].docs,[]);
  assert.equal((await request('viewer',inbox)).status,403);
  assert.equal((await request('viewer','/admin/organizations','PUT',it)).status,403);
  const toggle = async (who,id,enabled) => request(who,'/organizations/one/staff-access/'+id,'PUT',
    {enabled,revision:(await session(who)).revision});
  assert.equal((await toggle('viewer','admin',false)).status,403);
  assert.equal((await toggle('viewer','staff',false)).status,200);
  assert.equal((await request('staff','/session')).status,403);
  assert.equal((await toggle('viewer','staff',true)).status,200);
  await setRole('viewer','coordinator');
  const coordinator = await session('viewer');
  assert.deepEqual(coordinator.organizations[0].assignments,[]);
  assert.deepEqual(coordinator.organizations[0].staff,[]);
  assert.equal((await request('viewer',inbox,'POST')).status,200);
  assert.equal((await request('viewer','/organizations/two/notifications')).status,403);
  assert.equal((await toggle('viewer','staff',false)).status,403);
  assert.equal((await request('viewer','/organizations/one/files/packet')).status,404);
  assert.equal((await request('viewer','/admin/organizations','PUT',coordinator)).status,403);
});
