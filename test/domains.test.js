import {test} from 'node:test';
import assert from 'node:assert/strict';
import {domain,kind,findVerified,similar,checkNames,manageDomain,suggestion} from '../domains.js';
import {canRegister} from '../platform.js';
test('Personal mailboxes may register but cannot be matched or claimed. Known temporary mailboxes are blocked',()=>{
 for(const d of ['GMAIL.com','Yahoo.co.uk','Outlook.com','hotmail.com','icloud.com','proton.me','sub.gmail.com']){
  assert.equal(kind({},domain(d)),'public');
  assert.ok(canRegister({},'test@'+d));
 }
 assert.ok(!canRegister({},'user@x.mailinator.com'));
 for(const x of ['localhost','*.company.com','a b.com','a.example/path','127.0.0.1','https://company.com','a..company.com','user@company.com'])assert.equal(domain(x),'');
 assert.equal(domain('BÜCHER.example.'),'xn--bcher-kva.example');
 assert.equal(kind({},'notgmail.com'),'corporate');
});
test('Multiple domains, pending challenge exclusivity, exact scope, independent subsidiaries and expiry',async()=>{
 const [a,b]=[{id:'a',signInMethods:['password'],staff:[]},{id:'b'}];
 const state={organizations:[a,b],controls:{}};
 const send=(o,action,d,lookup)=>manageDomain({state,o,isOwner:true,input:{action,domain:d},lookup});
 const d='group.example';
 await send(a,'domainStart',d);await send(b,'domainStart',d);
 const c=state.controls.oa.domains[0];
 assert.notEqual(c.value,state.controls.ob.domains[0].value);
 await assert.rejects(send(b,'domainVerify',d,async()=>[[c.value]]));
 await send(a,'domainVerify',d,async()=>[[c.value]]);
 await assert.rejects(send(b,'domainVerify',d,async()=>[[state.controls.ob.domains[0].value]]));
 assert.equal(findVerified(state,d).org.id,'a');
 assert.equal(findVerified(state,d,c.expires),undefined);
 assert.equal(findVerified(state,'uk.'+d),undefined);
 await send(b,'domainStart','uk.'+d);
 await send(a,'domainStart','second.example');
 const id={email:'u@'+d,mfa:true,independent:true};
 assert.ok(suggestion(state,id,{memberships:{}}));
 a.removed=123;assert.equal(suggestion(state,id,{memberships:{}}),undefined);
});
test('Normalized duplicates and pending reservations are blocked, similar separate businesses flagged',()=>{
 const state={organizations:[{name:'Acme Consulting',id:'one'}],requests:[{label:'Other Co',type:'create',status:'pending'}]};
 assert.throws(()=>checkNames(state,[...state.organizations,{name:'  ACME   Consulting  ',id:'two'}]));
 assert.throws(()=>checkNames(state,[{name:'OTHER CO',id:'one'}]));
 assert.deepEqual(similar(state,'ACME Consulting Ltd.'),['Acme Consulting']);
 assert.deepEqual(similar(state,'Acme Consultng'),['Acme Consulting']);
 assert.deepEqual(similar(state,'Unrelated'),[]);
});
