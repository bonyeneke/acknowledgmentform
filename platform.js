import {kind,mailbox,manageDomain,listDomains,providers,suggestion,findVerified,proof,similar,nameKey} from './domains.js';
import {randomUUID} from 'node:crypto';
import {BadRequest,validateOrganizations} from './records.js';
import {control,overview} from './lifecycle.js';
import {assigned} from './public/roles.js';
import {enabled} from './public/methods.js';
import {log} from './audit.js';
import {Conflict} from './storage.js';

const check=(ok,msg)=>{if(!ok)throw new BadRequest(msg)};
const day=86400000;
const trialDefaults=state=>state.trial||{days:30,seats:25};
export const actor=id=>id.tenantId+'/'+id.objectId;
export const independent=id=>id.independent===true||id.bootstrap===true;
const admin=g=>['owner','admin'].includes(g?.role);
const owner=g=>g?.role==='owner'||g?.organizationOwner;
const norm=nameKey;
const at=()=>Date.now();
export function track(state,id,action,org=''){
 (state.platformLog??=[]).push({at:at(),actor:actor(id),action,org});
}
export function canRegister(state,email){
 const type=kind(state,mailbox(email));
 return !['disposable','invalid'].includes(type)&&(state.registration!=='invite'||state.invites?.includes(email));
}
export async function register(storage,id,name){
 const row=await storage.read('state.json'),state=row?JSON.parse(row.bytes):{organizations:[]};
 const accounts=state.accounts??=[];
 check(canRegister(state,id.email)&&!accounts.some(a=>a.email===id.email),'Registration unavailable. Try signing in.');
 accounts.push({id:id.objectId,email:id.email,name,created:at()});
 state.invites=state.invites?.filter(x=>x!==id.email);
 track(state,id,'Account registered');
 await storage.write('state.json',Buffer.from(JSON.stringify(state)),row?.revision??null);
}
const seats=o=>o.staff.filter(p=>!p.disabled&&p.active!==false).length;
const plan=(state,o)=>control(state,o.id).plan||{name:'Legacy',limit:0,end:null};
export function checkSeats(state,o,before=0){
 const p=plan(state,o),used=seats(o);
 if(used<=before)return;
 check(!p.end||p.end>at(),'Subscription expired. Renew before adding members.');
 check(!p.limit||used<=p.limit,'No licences available. Increase the seat limit first.');
}
export function guardMemberships(state,organizations){
 for(const o of organizations){
  const old=state.organizations.find(x=>x.id===o.id);
  checkSeats(state,o,old?seats(old):0);
  const c=control(state,o.id);
  for(const key of Object.keys(c.links||{})){
   const before=old.staff.find(p=>'u'+p.id===key),p=o.staff.find(p=>'u'+p.id===key);
   if(c.departed?.[key])check(p?.disabled&&!p.entraVerified,'A departed member must request access again.');
   check(p&&p.email===before.email&&p.localId===before.localId&&p.signIn==='password','A linked account cannot be reassigned to another login.');
  }
 }
}
export function dashboard(state,id,access){
 const me=actor(id),accounts=state.accounts||[],requests=state.requests||[];
 const workspaces=state.organizations.flatMap(o=>{
  const g=access.memberships[o.id];if(!g)return [];
  const c=control(state,o.id);
  return [{id:o.id,name:o.name,role:owner(g)?'Organization owner':g.role,admin:admin(g),owner:!!owner(g),
   ...(owner(g)?{domains:listDomains(state,o,true)}:{}),
   linked:c.links?.['u'+g.staffId]===me,
   ...(admin(g)?{plan:plan(state,o),used:seats(o),requests:requests.filter(r=>r.org===o.id&&r.status==='pending').map(({key,name,email,created})=>({key,name,email,created})),
    events:(state.audit?.['o'+o.id]||[]).slice(-50).reverse().map(({at,action,actor})=>({at,action,actor})),
    candidates:owner(g)?o.staff.filter(p=>enabled(p,o)&&assigned(p).includes('admin')&&p.id!==g.staffId).map(p=>({id:p.id,name:p.name,email:p.email})):[]}:{} )}];
 });
 const result={suggestion:suggestion(state,id,access),workspaces,personal:independent(id),platform:access.owner,
  name:accounts.find(a=>id.independent&&a.id===id.objectId)?.name||id.email,
  requests:requests.filter(r=>r.actor===me).map(({key,status,created,label,type})=>({key,status,created,label,type}))};
 if(access.owner){
  const directory=overview(state).map((row,i)=>({...row,domains:listDomains(state,state.organizations[i]),used:seats(state.organizations[i]),plan:plan(state,state.organizations[i])}));
  const users=new Set(accounts.map(a=>'account/'+a.id));
  for(const o of state.organizations)for(const p of o.staff){
   const linked=control(state,o.id).links?.['u'+p.id];
   users.add(linked||(p.entra?p.entra.tenantId+'/'+p.entra.objectId:o.id+'/'+p.id));
  }
  users.add(me);
  result.console={providers:providers(state),directory,trial:trialDefaults(state),invites:state.invites||[],users:users.size,accounts:accounts.length,registration:state.registration||'approval',
   pending:requests.filter(r=>r.status==='pending').length,queue:requests.filter(r=>r.type==='create'&&r.status==='pending').map(r=>({...r,similar:similar(state,r.label,r.key),verifiedFirm:findVerified(state,mailbox(r.email))?.org.name})),
   events:(state.platformLog||[]).slice(-100).reverse()};
 }
 return result;
}
function addMember(state,o,r,creator){
 const c=state.controls['o'+o.id];
 const former=o.staff.find(p=>c.links?.['u'+p.id]===r.actor&&c.departed?.['u'+p.id]);
 if(former){
  former.disabled=false;former.entraVerified=true;former.roles=['staff'];delete former.accessRole;
  delete c.departed['u'+former.id];checkSeats(state,o);return;
 }
 check(!o.staff.some(p=>norm(p.email)===r.email),'Email already on roster. Use the existing invitation or ask an administrator.');
 check(!Object.values(c.links||{}).includes(r.actor),'Already a member.');
 const p={id:randomUUID(),name:r.name,email:r.email,roles:[creator?'admin':'staff'],signIn:'password',localId:randomUUID(),entraVerified:true};
 o.staff.push(p);(c.links??={})['u'+p.id]=r.actor;
 if(creator)c.successor=p.id;
 checkSeats(state,o);
}
function create(state,r){
 check(!state.organizations.some(o=>norm(o.name)===norm(r.label)),'Organization name already in use.');
 const o={id:randomUUID(),name:r.label,signInMethods:['password','otp'],initialStaffCount:0,staff:[],docs:[],assignments:[],log:[]};
 state.controls['o'+o.id]={plan:{name:'Trial',limit:trialDefaults(state).seats,end:at()+trialDefaults(state).days*day}};
 state.organizations.push(o);r.org=o.id;
 addMember(state,o,r,true);
}
export async function update({state,revision,storage,security,identity:id,access,input,lookup}){
 if(input.revision!==revision)throw new Conflict('Workspace changed. Refresh and retry.');
 const {action}=input,me=actor(id),platform=access.owner;
 const requests=state.requests??=[];state.controls??={};
 const account=state.accounts?.find(a=>id.independent&&a.id===id.objectId);
 const pending=requests.find(r=>r.key===input.key&&r.status==='pending');
 let o=['domainStart','domainVerify','domainRelease','domainRemove','domainMode','domainSend','join','plan','approve','reject','transfer','leave'].includes(action)?state.organizations.find(x=>x.id===String(input.org||'').trim()):undefined,event='';
 const grant=o&&access.memberships[o.id];
 const controls=org=>state.controls['o'+org.id]??={};
 const requirePlatform=()=>check(platform,'Platform owner only.');
 const requirePersonal=()=>check(independent(id)&&id.mfa&&id.email,'Use a verified personal account.');
 if(['domainStart','domainVerify','domainRelease','domainRemove','domainMode','domainRule'].includes(action)){
  event=await manageDomain({state,o,input,platform,isOwner:owner(grant),security,id,lookup});
 }else if(action==='domainSend'){
  requirePersonal();
  const found=suggestion(state,id,access);
  check(found?.instant&&found.id===o?.id,'Direct joining is unavailable. Request approval instead.');
  await security.sendJoin(id,o);
  return {sent:true};
 }else if(action==='registration'){
  requirePlatform();check(['invite','approval','open'].includes(input.mode),'Choose a registration mode.');
  state.registration=input.mode;event='Registration mode set to '+input.mode;
 }else if(action==='trial'){
  requirePlatform();
  check(Number.isInteger(input.days)&&input.days>=1&&input.days<=365&&Number.isInteger(input.limit)&&input.limit>=1&&input.limit<=1000000,'Choose 1 to 365 days and a valid seat count.');
  state.trial={days:input.days,seats:input.limit};event='New trials set to '+input.days+' days and '+input.limit+' seats';
 }else if(action==='revoke'){
  requirePlatform();state.invites=(state.invites||[]).filter(e=>e!==input.email);event='Registration permission revoked';
 }else if(action==='invite'){
  requirePlatform();const email=norm(input.email);
  check(email.length<=254&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email),'Enter a valid email.');
  if(!(state.invites??=[]).includes(email))state.invites.push(email);
  event='Registration authorised';
 }else if(action==='plan'){
  requirePlatform();check(o&&['Trial','Starter','Business','Enterprise'].includes(input.plan),'Invalid subscription.');
  check(Number.isInteger(input.limit)&&input.limit>=Math.max(1,seats(o))&&input.limit<=1000000,'Seat limit must cover the active roster.');
  const end=input.end?Date.parse(input.end+'T00:00:00Z')+day:null;
  check(end===null?input.plan!=='Trial':Number.isFinite(end),'Choose a valid expiry date.');
  controls(o).plan={name:input.plan,limit:input.limit,end};event='Subscription set to '+input.plan+' · '+input.limit+' seats';
 }else if(action==='create'||action==='join'){
  requirePersonal();
  const name=account?.name||String(input.name||'').trim();
  check(name&&name.length<=150,'Enter your name.');
  const r={actor:me,email:id.email,name,created:at(),key:randomUUID(),type:action,status:'pending'};
  check(requests.filter(x=>x.actor===me&&x.status==='pending').length<10,'Review pending requests first.');
  if(action==='create'){
   r.label=String(input.label||'').trim();
   check(r.label&&r.label.length<=120&&!state.organizations.some(x=>norm(x.name)===norm(r.label))&&!requests.some(x=>x.type==='create'&&x.status==='pending'&&norm(x.label)===norm(r.label)),'Choose a different organization name.');
   const review=similar(state,r.label).length||findVerified(state,mailbox(id.email));
   if(platform||state.registration==='open'&&!review){create(state,r);r.status='approved';o=state.organizations.at(-1)}
   event=r.status==='pending'?'Creation requested':'Organization created';
  }else{
   const c=o&&control(state,o.id);
   const former=o?.staff.some(p=>c.links?.['u'+p.id]===me&&c.departed?.['u'+p.id]);
   check(o&&!o.removed&&!grant&&o.signInMethods?.includes('password')&&(former||!o.staff.some(p=>norm(p.email)===id.email))&&!requests.some(x=>x.actor===me&&x.org===o.id&&x.status==='pending'),'Cannot request membership. Check the code, pending requests or existing invitation.');
   r.org=o.id;r.label=o.name;event='Membership requested';
   if(input.instant===true){
    const found=suggestion(state,id,access);
    check(!former&&found?.instant&&found.id===o.id,'Direct joining is unavailable. Request approval instead.');
    const claim=findVerified(state,found.domain).claim;
    await security.verifyJoin(id,o,input.code);
    await proof(claim,lookup);
    check(claim.expires>at(),'Domain verification expired.');
    addMember(state,o,r,false);r.status='approved';event='Joined via verified domain · '+found.domain;
   }
  }
  requests.push(r);
 }else if(action==='withdraw'){
  check(pending&&pending.actor===me,'Request unavailable.');o=state.organizations.find(x=>x.id===pending.org);pending.status='withdrawn';event='Request withdrawn';
 }else if(action==='approve'||action==='reject'){
  check(pending,'Request unavailable.');
  if(pending.type==='create'){
   o=undefined;
   requirePlatform();if(action==='approve'){create(state,pending);o=state.organizations.at(-1)}
  }else{
   check(o&&!o.removed&&pending.org===o.id&&admin(grant)&&pending.actor!==me,'Organization administrator required.');
   if(action==='approve'){
    check(o.signInMethods?.includes('password'),'Password accounts are disabled.');
    addMember(state,o,pending,false);
   }
  }
  pending.status=action==='approve'?'approved':'rejected';
  event=(pending.type==='create'?'Organization':'Membership')+' '+pending.status;
 }else if(action==='transfer'||action==='leave'){
  check(o&&grant&&!o.removed,'Membership unavailable.');
  const c=controls(o);
  if(action==='transfer'){
   check(owner(grant)&&c.successor===grant.staffId,'Current organization owner required.');
   const next=o.staff.find(p=>p.id===input.target);
   check(next&&next.id!==grant.staffId&&assigned(next).includes('admin')&&enabled(next,o)&&await security.enrolled(o,next,c.links?.['u'+next.id]),'Choose another administrator who has enrolled MFA.');
   check(await security.confirm(id,input.code),'Use a fresh authenticator code.');
   c.successor=next.id;event='Ownership transferred to '+next.id;
  }else{
   check(!owner(grant)&&c.links?.['u'+grant.staffId]===me,'Transfer ownership before leaving.');
   const p=o.staff.find(x=>x.id===grant.staffId);
   (c.departed??={})['u'+p.id]=true;
   p.disabled=true;p.entraVerified=false;event='Member left workspace';
  }
 }else throw new BadRequest('Unknown action.');
 validateOrganizations(state.organizations);
 if(o)log(state,o,id,event,['approve','reject','withdraw'].includes(action)?pending.key:'');
 track(state,id,event,o?.id);
 await storage.write('state.json',Buffer.from(JSON.stringify(state)),revision);
}
