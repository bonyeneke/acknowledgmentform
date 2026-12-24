import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notifications,gateway} from '../notifications.js';
import {due} from '../public/schedule.js';
import {testStorage} from '../storage.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const eight = Date.parse('2026-12-24T07:00:00Z');
const day = 86400000;
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'ack-mail-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const storage = testStorage(dir);
  const org = {id:'one',name:'Test',entraSettings:{tenantId:'tenant'},
    staff:[{id:'a',name:'Ada',email:'ada@example.org',entraVerified:true,entra:{tenantId:'tenant',objectId:'a'}}],
    docs:[{id:'policy',title:'Policy',version:'1'},{id:'rules',title:'Rules',version:'2'}],
    assignments:[{staff:'a',doc:'policy',due:eight+7*day},{staff:'a',doc:'rules',due:eight+day}]};
  let revision = null;
  async function save() {revision = await storage.write('state.json',Buffer.from(JSON.stringify({organizations:[org]})),revision);}
  await save();
  const f = {now:eight,org,save,messages:[],fail:false};
  f.make = () => notifications({storage,origin:'https://example.org',clock:()=>f.now,deliver:async m=>{
    f.messages.push(m); if(f.fail) throw Error('HTTP 503'); return 'receipt';
  }});
  f.mail=f.make();
  return f;
}
test('Lagos daily boundary, summary, restart and concurrent checks',async t=>{
  const f = await fixture(t);
  f.now--; await f.mail.tick(); assert.equal(f.messages.length,0);
  f.now++; await Promise.all([f.mail.tick(),f.make().tick()]);
  assert.equal(f.messages.length,1);
  assert.match(f.messages[0].text,/Policy.*\n.*Rules/);
  assert.deepEqual(f.messages[0].to,['ada@example.org']);
  await f.make().run('one',true);assert.equal(f.messages.length,1);
  f.now+=day;await f.mail.tick();assert.equal(f.messages.length,2);
  assert.equal(due(eight+day,eight,{unit:'days',interval:2}),false);
  assert.equal(due(eight+7200000,eight,{unit:'hours',interval:2}),true);
});
test('new assignment before 8, no same-day repeat, completion, archive and disabled sign-in',async t=>{
  const f=await fixture(t);
  f.now-=50000;f.org.assignments[0].assignedAt=f.now;await f.save();
  await f.mail.tick();assert.match(f.messages[0].subject,/New assignment/);
  f.org.docs[1].archived=true;await f.save();f.now=eight;await f.mail.tick();
  f.now+=day;f.org.staff[0].entraVerified=false;await f.save();await f.mail.tick();
  f.org.staff[0].entraVerified=true;
  Object.assign(f.org.assignments[0],{acknowledgedAt:eight,agreedAt:eight});
  await f.save();await f.mail.tick();assert.equal(f.messages.length,1);
  f.org.assignments[0].declinedAt=eight;await f.save();await f.mail.tick();
  assert.equal(f.messages.length,2);assert.doesNotMatch(f.messages[1].text,/Rules/);
});
test('failed sends logged and retried after backoff',async t=>{
  const f=await fixture(t);f.fail=true;
  await f.mail.tick();await f.mail.tick();
  assert.equal(f.messages.length,1);assert.match((await f.mail.history('one'))[0].message,/failed/);
  f.now+=900000;f.fail=false;await f.mail.tick();
  assert.match((await f.mail.history('one'))[0].message,/accepted by gateway/);
});
test('gateway requires a positive receipt',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({success:true}));
  await assert.rejects(gateway({}),/Unconfirmed/);
  mock.mock.mockImplementation(async()=>Response.json({success:true,messageId:'abc'}));
  assert.equal(await gateway({}),'abc');
});
