import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {testStorage} from '../storage.js';
import {hybrid,authenticator} from '../hybrid.js';
import {createApplication} from '../server.js';
import {mergeAdminChanges} from '../records.js';
import {notifications} from '../notifications.js';
import {reconcileEntraMembers} from '../public/entra-reconciliation.js';
const origin='https://example.test',ownerIdentity={tenantId:'local-owner',objectId:'reserved'};
async function setup(t){
 const dir=await mkdtemp('/tmp/ackhybrid-'),storage=testStorage(dir),messages=[];
 const o={id:'firm',name:'Firm',signInMethods:['password','otp'],staff:['password','otp'].map((signIn,i)=>({signIn,name:'Sample '+i,id:'person'+i,email:signIn+'@example.org',localId:'local'+i,entraVerified:true})),docs:[{id:'abc',title:'Welcome',kind:'statement',statement:'Hi',version:'1',level:1,managerDay:5,officerDay:10}],assignments:[{staff:'person1',doc:'abc',due:Date.now()+86400000,assignedAt:Date.now()}],log:[]};
 const save=async()=>storage.write('state.json',Buffer.from(JSON.stringify({organizations:[o]})),(await storage.read('state.json'))?.revision??null);
 await save();
 let now=Date.now();
 const deliver=async msg=>{messages.push(msg);return 'simulated'};
 const security=hybrid({storage,deliver,clock:()=>now,env:{APP_ORIGIN:origin,LOCAL_OWNER_EMAIL:'owner@example.org',SESSION_KEY:'10'.repeat(32)}});
 const mail=notifications({storage,deliver,origin});
 const server=createServer(createApplication({storage,identify:security.identify,security,ownerIdentity,mail}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true})});
 const url='http://127.0.0.1:'+server.address().port;
 const call=async(path,body,cookie='',site=origin)=>{
  const r=await fetch(url+path,{method:body?'POST':'GET',redirect:'manual',headers:{origin:site,cookie,'X-Acknowledgment-Request':'1','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=r.headers.get('content-type')?.includes('json')?await r.json():await r.text();
  return {status:r.status,data,cookie:r.headers.get('set-cookie')?.split(';')[0],location:r.headers.get('location')};
 };
 const code=async(person,purpose)=>{
  assert.equal((await call('/auth/code',{...person,purpose})).status,200);
  return messages.at(-1).text.match(/code is (\d{8})/)[1];
 };
 return {o,storage,messages,call,mail,save,code,advance:ms=>now+=ms,time:()=>now};
}
const otp={org:'firm',email:'otp@example.org'},pw={org:'firm',email:'password@example.org'},password='Test-only fixture passphrase 48389';
test('Local password setup, reset, old sessions, external origin and reauthentication',async t=>{
 const f=await setup(t),{call,code}=f;
 assert.equal((await call('/auth/code',{...pw,purpose:'reset'},'','https://other.test')).status,403);
 const token=await code(pw,'reset');
 assert.equal((await call('/auth/reset',{...pw,password,code:token})).status,200);
 assert.equal((await call('/auth/reset',{...pw,password,code:token})).status,401);
 const login=await call('/auth/password',{...pw,password,verify:true});
 assert.equal(login.status,200);
 assert.equal((await call('/api/session',null,login.cookie)).status,428);
 const {data:{secret,ticket}}=await call('/auth/enrol',{},login.cookie);
 const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
 const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
 const verified=await call('/auth/factor',{ticket,code:authenticator(key,Math.floor(f.time()/30000))},login.cookie);
 assert.equal(verified.status,200);
 const session=await call('/api/session',null,verified.cookie);
 assert.equal(session.data.provider,'password');assert.ok(session.data.fresh);
 assert.equal(session.data.organizations[0].staff.length,1);
 f.advance(61000);
 const again=await code(pw,'reset');
 assert.equal((await call('/auth/reset',{...pw,password:password+'x',code:again})).status,200);
 assert.equal((await call('/api/session',null,verified.cookie)).status,401);
 assert.equal((await call('/auth/password',{...pw,password})).status,401);
});
test('Email OTP is single-use, bound to organisation and method, and blocked on disable',async t=>{
 const f=await setup(t),{call,code}=f;
 const token=await code(otp,'otp');
 for(const person of [pw,{...otp,org:'other'}])assert.equal((await call('/auth/otp',{...person,code:token})).status,401);
 const r=await call('/auth/otp',{...otp,code:token});
 assert.equal(r.status,200);assert.equal((await call('/auth/otp',{...otp,code:token})).status,401);
 const session=await call('/api/session',null,r.cookie);
 assert.equal(session.data.memberships.firm.staffId,'person1');
 const response=await call('/api/organizations/firm/responses/abc',{action:'acknowledge'},r.cookie);
 assert.equal(response.data.record.provider,'Email one-time code');
 f.o.staff[1].entraVerified=false;await f.save();
 assert.equal((await call('/api/session',null,r.cookie)).status,401);
});
test('OTP expiry and rate limits',async t=>{
 const f=await setup(t);const token=await f.code(otp,'otp');
 f.advance(601000);assert.equal((await f.call('/auth/otp',{...otp,code:token})).status,401);
 for(let i=0;i<7;i++)await f.call('/auth/otp',{...otp,code:'12345678'});
 assert.equal((await f.call('/auth/otp',{...otp,code:'12345678'})).status,429);
});
test('Standalone owner requires authenticator enrolment and rejects reused factor',async t=>{
 const f=await setup(t),{call,code}=f;
 const owner={email:' Owner@Example.org '};
 const token=await code(owner,'reset');
 await call('/auth/reset',{...owner,password,code:token});
 const user=await call('/auth/password',{...owner,password});
 assert.equal((await call('/api/session',null,user.cookie)).status,428);
 const {data:{secret,ticket}}=await call('/auth/enrol',{},user.cookie);
 const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
 const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
 const proof={ticket,code:authenticator(key,Math.floor(f.time()/30000))};
 const verified=await call('/auth/factor',proof,user.cookie);
 assert.equal(verified.status,200);
 assert.equal((await call('/api/session',null,verified.cookie)).data.owner,true);
 assert.equal((await call('/auth/factor',proof,user.cookie)).status,401);
 assert.equal((await call('/auth/enrol',{},user.cookie)).data.enrolled,true);
 assert.equal(authenticator(Buffer.from('12345678901234567890'),1),'287082');
});
test('Invitations, reminders and no accidental Entra linking',async t=>{
 const f=await setup(t),{o,mail}=f;
 await mail.activation.manage(o,{role:'owner',grants:['directory']},{ids:['person1']},ownerIdentity);
 await mail.activation.run(o.id);
 const url=f.messages[0].text.match(/https:\/\/example.test(\/activate\/\S+)/)[1];
 assert.match((await f.call(url)).location,/signin.html\?org=firm&method=otp/);
 await mail.run(o.id,true);assert.ok(f.messages.some(x=>x.subject.includes('New assignment')));
 const incoming=structuredClone(o);incoming.staff[0].email='different@example.org';
 const changed=mergeAdminChanges([o],[incoming],{owner:true,memberships:{}},ownerIdentity)[0];
 assert.equal(changed.staff[0].entraVerified,false);assert.notEqual(changed.staff[0].localId,o.staff[0].localId);
 const result=reconcileEntraMembers({...o,entraSettings:{tenantId:'test'}},[{name:'John',email:otp.email,objectId:'newid'}]);
 assert.equal(result[0].action,'review');
});
test('Sign-in page loads, organisation policy blocks local accounts and logout invalidates replay',async t=>{
 const f=await setup(t);
 for(const file of ['signin.html','signin.js','signin.css','methods.js','qr.js'])assert.equal((await f.call('/'+file)).status,200);
 const r=await f.call('/auth/otp',{...otp,code:await f.code(otp,'otp')});
 f.o.signInMethods=['entra'];await f.save();
 assert.equal((await f.call('/api/session',null,r.cookie)).status,401);
 f.o.signInMethods=['otp'];await f.save();
 assert.equal((await f.call('/auth/logout',{},r.cookie)).status,303);
 assert.equal((await f.call('/api/session',null,r.cookie)).status,401);
});
test('Email-first discovery routes active accounts without disclosing firm names',async t=>{
 const f=await setup(t);
 const discover=email=>f.call('/auth/discover',{email});
 for(const email of ['owner@example.org','none@example.org',pw.email])assert.deepEqual((await discover(email)).data,{provider:'password'});
 const email=otp.email.toUpperCase();
 assert.deepEqual((await discover(email)).data,{provider:'otp'});
 const code=await f.code({email},'otp');
 assert.ok((await f.call('/auth/otp',{email,code})).cookie);
 f.o.staff[1].disabled=true;await f.save();
 assert.deepEqual((await discover(email)).data,{provider:'password'});
});
test('Shared mailbox requires single-use verification before showing organisations',async t=>{
 const f=await setup(t),email=pw.email;
 const other={...f.o,id:'second',name:'Second'};
 const row=await f.storage.read('state.json');
 await f.storage.write('state.json',Buffer.from(JSON.stringify({organizations:[f.o,other]})),row.revision);
 const discover=code=>f.call('/auth/discover',{email,code});
 assert.deepEqual((await discover()).data,{verify:true});
 assert.equal((await discover('00000000')).status,401);
 assert.equal((await f.call('/auth/password',{email,password})).status,401);
 const code=f.messages[0].text.match(/code is (\d{8})/)[1];
 assert.deepEqual((await discover(code)).data.choices.map(x=>x.name),['Firm','Second']);
 assert.equal((await discover(code)).status,401);
});
test('Owner discovery stays private and explicit staff access remains separate',async t=>{
 const f=await setup(t),email='owner@example.org';
 f.o.staff[1].email=email;await f.save();
 assert.doesNotMatch((await f.call('/signin.html')).data,/platform owner|owner=1/i);
 assert.deepEqual((await f.call('/auth/options')).data,{entra:false});
 assert.deepEqual((await f.call('/auth/discover',{email})).data,{provider:'password'});
 await f.code({email},'reset');
 const code=await f.code({org:'firm',email},'otp');
 assert.equal((await f.call('/auth/otp',{email,code})).status,401);
 const user=await f.call('/auth/otp',{org:'firm',email,code});
 assert.ok(user.cookie);
 assert.equal((await f.call('/api/session',null,user.cookie)).data.owner,false);
});
test('Sign-in links require the matching mailbox, expire and cannot be reused or requested for passwords',async t=>{
 const f=await setup(t);
 const request=person=>f.call('/auth/code',{...person,purpose:'otp',delivery:'link'});
 await request(pw);
 assert.equal(f.messages.length,0);
 async function send(){
  await request(otp);
  return f.messages.at(-1).text.match(/#ticket=([\w-]+)/)[1];
 }
 const ticket=await send();
 const redeem=(ticket,email=otp.email)=>f.call('/auth/otp',{ticket,email});
 assert.equal((await redeem(ticket,pw.email)).status,401);
 assert.ok((await redeem(ticket)).cookie);
 assert.equal((await redeem(ticket)).status,401);
 f.advance(61000);
 const expired=await send();
 f.advance(610000);
 assert.equal((await redeem(expired)).status,401);
});
test('New passwords require 8 characters, a letter and a number',async t=>{
 const f=await setup(t),code=await f.code(pw,'reset');
 const reset=password=>f.call('/auth/reset',{...pw,password,code});
 for(const invalid of ['abcdef1','abcdefghijkl','123456789012','a'.repeat(256)+'1'])
  assert.equal((await reset(invalid)).status,400);
 const password='abcdefg1';
 assert.equal((await reset(password)).status,200);
 const login=await f.call('/auth/password',{...pw,password});
 assert.equal(login.status,200);
 assert.equal((await f.call('/api/session',null,login.cookie)).status,428);
 assert.equal((await f.call('/auth/factor',{code:'invalid'},login.cookie)).status,401);
});
