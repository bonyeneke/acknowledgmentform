import {BadRequest,localId} from './records.js';
import {enabled,local} from './public/methods.js';
import {assigned} from './public/roles.js';
import {log} from './audit.js';
import {Conflict} from './storage.js';

const grace=30*86400000;
const check=(condition,message)=>{if(!condition)throw new BadRequest(message)};
export const control=(state,id)=>state.controls?.['o'+id]||{};
export const statusOf=(state,o)=>control(state,o.id).status||(o.removed?'archived':'active');
const eligible=(o,p)=>enabled(p,o)&&assigned(p).includes('admin');
export function overview(state){
 return state.organizations.map(o=>{
  const c=control(state,o.id);
  return {id:o.id,name:o.name,count:o.staff.length,status:statusOf(state,o),due:c.due,
   left:!!c.successor,items:o.docs.length,completed:o.assignments.filter(a=>a.agreedAt).length};
 });
}
export function protect(state,proposed,access){
 check(Array.isArray(proposed),'Expected organization records.');
 for(const o of proposed){
  const old=state.organizations.find(x=>x.id===o?.id);
  check(!old||access.memberships[o.id],'Workspace unavailable.');
  check(!o?.removed&&!state.retired?.['o'+o?.id],'Use the organization controls to change availability.');
 }
}
export function protectOwners(state,organizations){
 for(const o of organizations){
  const id=control(state,o.id).successor;
  if(!id||o.removed)continue;
  const p=o.staff.find(x=>x.id===id),before=state.organizations.find(x=>x.id===o.id).staff.find(x=>x.id===id);
  check(p&&eligible(o,p)&&p.email===before.email&&p.localId===before.localId&&JSON.stringify(p.entra)===JSON.stringify(before.entra),
   'The organization owner must remain an enabled administrator.');
 }
}
export async function change({state,revision,identity,security,storage,input,access,now=Date.now()}){
 const {id,action,name,confirmation,code,successor}=input;
 if(input.revision!==revision)throw new Conflict('Reload before changing the organization.');
 const o=state.organizations.find(x=>x.id===id);
 check(o&&localId(id)&&o.name===name,'Enter the exact organization name.');
 const c=(state.controls??={})['o'+id]??={};
 const status=statusOf(state,o);
 const allowed={active:['suspend','archive','delete','leave'],suspended:['restore','archive','delete'],archived:['restore','delete'],pending:['restore']};
 check(allowed[status]?.includes(action),'This action is unavailable.');
 if(action==='delete'||action==='leave'){
  check(confirmation===true,'Confirm the consequences before proceeding.');
  if(action==='leave'){
   const person=o.staff.find(p=>p.id===successor);
   check(!c.successor&&person&&eligible(o,person)&&successor!==access.memberships[id]?.staffId&&
    (!identity.email||person.email?.toLowerCase()!==identity.email.toLowerCase()),'Choose another enabled administrator.');
   check(await security.enrolled(o,person,c.links?.['u'+person.id]),'The new owner must first sign in and enrol an authenticator.');
  }
  check(await security.confirm(identity,code),'Enter a fresh authenticator code. Wait for the next code if already used.');
 }
 if(action==='restore'){
  delete o.removed;delete c.due;c.status='active';
 }else if(action==='leave'){
  const linked=o.staff.find(p=>p.id===access.memberships[id]?.staffId);
  if(linked)linked.entraVerified=false;
  c.successor=successor;
 }else{
  o.removed=now;
  c.status=({suspend:'suspended',archive:'archived',delete:'pending'})[action];
  if(action==='delete')c.due=now+grace;
 }
 log(state,o,identity,'Organization '+action,JSON.stringify({at:now,status:statusOf(state,o),due:c.due,successor:c.successor,confirmed:confirmation===true}));
 (state.platformLog??=[]).push({at:now,actor:identity.tenantId+'/'+identity.objectId,action:'Organization '+action,org:o.id});
 await storage.write('state.json',Buffer.from(JSON.stringify(state)),revision);
}
export async function cleanOrganizations(storage,security,now=Date.now()){
 const row=await storage.read('state.json');if(!row)return;
 const state=JSON.parse(row.bytes);
 const due=state.organizations.filter(o=>{
  const c=control(state,o.id);
  return localId(o.id)&&o.removed&&c.status==='pending'&&Number.isSafeInteger(c.due)&&c.due>=o.removed+grace&&c.due<=now;
 });
 if(!due.length)return;
 const keys=[],prefixes=[];
 for(const o of due){
  const id=o.id;
  keys.push('activation/'+id,'notifications/'+id,'evidence/'+id);
  prefixes.push('files/'+id+'/','pack/'+id+'/');
  for(const p of o.staff)if(local(p)&&p.localId)keys.push(security.localKey(o,p));
  for(const field of ['controls','audit','delegations'])if(state[field])delete state[field]['o'+id];
  (state.retired??={})['o'+id]=now;
 }
 if(state.requests)state.requests=state.requests.filter(r=>!due.some(o=>r.org===o.id));
 state.organizations=state.organizations.filter(o=>!due.includes(o));
 await storage.write('state.json',Buffer.from(JSON.stringify(state)),row.revision,{keys,prefixes});
}
