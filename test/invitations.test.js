import {test} from 'node:test';
import assert from 'node:assert/strict';
import {invitations} from '../invitations.js';
import {testStorage} from '../storage.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {stage,defaults} from '../public/activation.js';
const admin={role:'owner',grants:['directory']},day=86400000;
async function fixture(t){
 const dir=await mkdtemp('/tmp/invite-test-');
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const storage=testStorage(dir),o={id:'one',name:'One',entraSettings:{tenantId:'tenant'},staff:['a','b','m','c','disabled'].map(id=>({name:id,id,email:id+'@example.org',entraVerified:id!=='disabled',entra:{objectId:id,tenantId:'tenant'},roles:id==='c'?['compliance']:['staff'],manager:'m',officer:'c'}))};
 const f={o,storage,now:Date.now(),messages:[]};
 let rev=null;
 f.save=async()=>rev=await storage.write('state.json',Buffer.from(JSON.stringify({organizations:[o]})),rev);
 await f.save();
 f.make=()=>invitations({storage,origin:'https://example.org',clock:()=>f.now,deliver:async msg=>{if(f.fail)throw Error();f.messages.push(msg);return 'receipt'}});
 f.service=f.make();f.manage=input=>f.service.manage(o,admin,input,{});
 f.run=()=>f.service.run('one');
 return f;
}
test('Bulk queue, scoped unique links, restart, no repeats, scanner open and direct sign-in',async t=>{
 const f=await fixture(t);
 assert.equal((await f.manage({ids:['a','b','disabled','a']})).count,2);
 assert.equal((await f.manage({ids:['b']})).count,0);
 await Promise.all([f.run(),f.make().run('one')]);
 assert.equal(f.messages.length,2);
 assert.ok(f.messages.every(m=>m.to.length===1));
 const token=m=>m.text.match(/one\/([a-f0-9]+)/)[1];
 const first=token(f.messages[0]);
 assert.notEqual(first,token(f.messages[1]));
 assert.equal(await f.service.open(f.o,first),'tenant');
 assert.equal(stage((await f.manage()).rows.a),'Link opened');
 await f.service.login(f.o,f.o.staff[0],f.now);
 await f.service.login(f.o,f.o.staff[1],f.now);
 f.now+=day;await f.run();
 assert.equal(f.messages.length,2);
 assert.equal((await f.manage({ids:['a']})).count,0);
 assert.equal(await f.service.open(f.o,first),undefined);
 assert.equal((await f.manage()).rows.b.clicked,undefined);
});
test('Reminders, escalation, expiry and day ten flag',async t=>{
 const f=await fixture(t);await f.manage({ids:['a']});await f.run();
 const token=f.messages[0].text.match(/one\/([a-f0-9]+)/)[1];
 for(const delta of [1,2,2,2,3]){f.now+=day*delta;await f.run();await f.run()}
 assert.deepEqual(f.messages.map(m=>m.to[0][0]),['a','a','a','m','c']);
 assert.equal(await f.service.open(f.o,token),undefined);
 const r=(await f.manage()).rows.a;assert.equal(stage(r,f.now),'Outstanding');assert.equal(r.reminders,2);
});
test('Opt-in excludes existing users, rate limit persists and access is rechecked',async t=>{
 const f=await fixture(t);await f.manage({settings:{...defaults,auto:true,rate:1}});await f.run();assert.equal(f.messages.length,0);
 f.o.staff[4].entraVerified=true;await f.save();await f.run();assert.equal(f.messages.length,1);
 await f.manage({ids:['a','b']});await f.make().run('one');assert.equal(f.messages.length,1);
 f.o.staff[0].entraVerified=false;await f.save();f.now+=60000;await f.run();assert.equal(f.messages[1].to[0],'b@example.org');
 await assert.rejects(f.service.manage(f.o,{role:'reports',grants:['reports']},{ids:['c']},{}));
});
test('Gateway backoff, terminal failure and explicit retry',async t=>{
 const f=await fixture(t);f.fail=true;await f.manage({ids:['a']});
 for(const minutes of [0,15,30,60]){f.now+=minutes*60000;await f.run()}
 assert.equal(stage((await f.manage()).rows.a),'Failed');
 f.fail=false;await f.manage({ids:['a']});await f.run();assert.equal(f.messages.length,1);
});
test('Missing manager does not prevent officer escalation',async t=>{
 const f=await fixture(t);delete f.o.staff[0].manager;await f.save();
 await f.manage({settings:{...defaults,remind:false}});await f.manage({ids:['a']});await f.run();
 f.now+=7*day;await f.run();assert.deepEqual(f.messages[1].to,['c@example.org']);
});
test('New organisation defaults, opt-out, explicit invitation and restart',async t=>{
 const f=await fixture(t);
 f.o.autoInviteDefault=true;
 f.o.staff[0].initialInvite=false;
 await f.save();
 assert.equal((await f.manage()).settings.auto,true);
 await f.run();
 assert.equal(f.messages.length,3);
 await f.manage({settings:{...defaults,auto:false}});
 f.o.staff.push(...['x','y'].map(id=>({...f.o.staff[1],id,email:id+'@example.org',entra:{tenantId:'tenant',objectId:id},initialInvite:id==='x'?true:undefined})));
 await f.save();
 await f.make().run('one');
 await f.run();
 assert.equal(f.messages.length,4);
 assert.deepEqual(f.messages.at(-1).to,['x@example.org']);
 assert.equal((await f.manage()).settings.auto,false);
});
test('Roster distinguishes uninvited, queued, sent, retry, active and disabled',async()=>{
 const {rosterAction}=await import('../public/activation.js');
 assert.equal(rosterAction(true,{}),'Send invitation');
 assert.equal(rosterAction(true,{queued:1}),'Queued');
 assert.equal(rosterAction(true,{sent:1}),'Resend invitation');
 assert.equal(rosterAction(true,{failed:true}),'Retry invitation');
 assert.equal(rosterAction(true,{first:1}),'Active ✓');
 assert.equal(rosterAction(false,{pendingInvitation:true}),'Send invitation');
 assert.equal(rosterAction(false,{first:1}),'Enable account');
});
test('Own account and activated staff are excluded from individual and bulk queues',async t=>{
 const f=await fixture(t);
 const manage=ids=>f.service.manage(f.o,{...admin,staffId:'a'},{ids},{},{email:'C@example.org'});
 await f.service.login(f.o,f.o.staff[1],f.now);
 assert.equal((await manage(['a'])).count,0);
 const book=await manage(['a','b','c','m']);
 assert.equal(book.count,1);
 assert.equal(book.rows.a.self,true);
 assert.equal(book.rows.c.self,true);
 await f.run();
 assert.deepEqual(f.messages.map(m=>m.to),[['m@example.org']]);
 const {rosterAction}=await import('../public/activation.js');
 assert.equal(rosterAction(true,null,true),'You');
 assert.equal(rosterAction(true,null),'Checking status…');
 assert.equal(rosterAction(true,book.rows.a),'You');
 assert.equal(rosterAction(true,book.rows.b),'Active ✓');
});
test('Restore prior login evidence and exclude self from automatic invitations',async t=>{
 const f=await fixture(t);
 const rows={ub:{identity:'tenant/b',history:[{at:f.now-5},{at:f.now-10}]}};
 await f.storage.write('activation/one',Buffer.from(JSON.stringify({rows,settings:{...defaults,auto:true}})),null);
 const book=await f.service.manage(f.o,{...admin,staffId:'a'},{ids:['a','b']},{});
 assert.equal(book.rows.b.first,f.now-10);
 assert.equal(book.rows.b.last,f.now-5);
 assert.equal(book.count,0);
 await f.run();
 assert.deepEqual(f.messages.map(m=>m.to[0]).sort(),['c@example.org','m@example.org']);
});
