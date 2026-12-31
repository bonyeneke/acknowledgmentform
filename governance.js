import {randomUUID} from 'node:crypto';
import {BadRequest} from './records.js';
import {Conflict} from './storage.js';
import {assigned,catalog} from './public/roles.js';
import {enabled} from './public/methods.js';
import {delegated,log} from './audit.js';
const control=(state,id)=>state.controls?.['o'+id]||{};

const requireThat=(ok,message)=>{if(!ok)throw new BadRequest(message)};
const owner=g=>g?.role==='owner'||g?.organizationOwner;
const account=id=>id.tenantId+'/'+id.objectId;
const policy=c=>c.mfaPolicy||{mode:'privileged',roles:[],people:[]};
const roleNames=o=>({...catalog(o),manager:'Line Manager'});
const selected=(o,g,p)=>p.people.includes(g.staffId)||p.roles.some(role=>
 role==='manager'?o.staff.some(member=>member.manager===g.staffId):g.roles.includes(role));
export function requirements(state,access,id){
 const reasons=new Set();
 if(access.owner)reasons.add('Platform Owner');
 if(id.provider==='password')reasons.add('Local password');
 for(const o of state.organizations){
  const g=access.memberships[o.id];if(!g)continue;
  if(owner(g)||g.grants.length||delegated(state,o,g))reasons.add('Privileged access');
  const p=policy(control(state,o.id));
  if(p.mode==='all'||p.mode==='selected'&&selected(o,g,p))reasons.add('Organization policy');
 }
 return [...reasons];
}
const eligible=(o,p,c)=>p&&p.id!==c.successor&&assigned(p).includes('admin')&&enabled(p,o)&&
 !c.links?.['u'+p.id]?.startsWith('local-owner/');
const personKey=(p,c)=>JSON.stringify([p.id,c.links?.['u'+p.id],p.localId,p.email,p.entra?.tenantId,p.entra?.objectId]);
function parties(o,c,g,id){
 return o.staff.filter(p=>eligible(o,p,c)&&p.id!==g?.staffId&&(!id.email||p.email?.toLowerCase()!==id.email.toLowerCase()))
  .map(p=>({id:p.id,label:p.name+' · '+(p.email||p.id)}));
}
function display(o,c,access,id,platform){
 const g=access.memberships[o.id],t=c.transfer;
 const pending=t&&t.expires>Date.now();
 const canManage=!!owner(g);
 const target=pending&&o.staff.find(p=>p.id===t.target);
 const canRespond=!!(target&&target.id===g?.staffId&&personKey(target,c)===t.binding&&eligible(o,target,c));
 const previous=o.staff.find(p=>p.id===c.successor);
 return {
  id:o.id,name:o.name,current:previous?.name||'Platform Owner',canManage,
  candidates:(platform||canManage)?parties(o,c,g,id):[],
  ...(canManage?{policy:policy(c),roles:roleNames(o),people:o.staff.map(p=>({id:p.id,name:p.name,email:p.email}))}:{}),
  ...(pending?{pending:{key:t.key,type:t.type,to:t.to,expires:t.expires,canRespond,
    canCancel:platform||canManage&&t.type!=='recovery'}}:{}),
  history:(c.ownershipHistory||[]).slice(-100).reverse().map(({evidence,reason,...entry})=>platform?{...entry,evidence,reason}:entry)
 };
}
export function securityView(state,access,id){
 const workspaces=[],recoveries=[];
 for(const o of state.organizations){
  if(o.removed)continue;
  const c=control(state,o.id),g=access.memberships[o.id];
  if(!access.owner&&!owner(g)&&g?.role!=='admin')continue;
  const view=display(o,c,access,id,access.owner);
  if(owner(g)||g?.role==='admin')workspaces.push(view);
  if(access.owner&&c.successor)recoveries.push(view);
 }
 return {personal:!!id.personalMfa,verified:!!id.mfa,reasons:requirements(state,access,id),workspaces,recoveries};
}
const duration=7*86400000;
const confirm=async(security,id,code)=>requireThat(id.mfa&&await security.confirm(id,code),'Enter a fresh authenticator code. Wait for the next one if already used.');
export async function govern({state,revision,storage,security,identity:id,access,input}){
 if(input.revision!==revision)throw new Conflict('Settings changed. Reload and try again.');
 const o=state.organizations.find(x=>x.id===input.org&&!x.removed);
 requireThat(o&&id.mfa,'An active organization and MFA are required.');
 const g=access.memberships[o.id],c=(state.controls??={})['o'+o.id]??={};
 const now=Date.now(),actor=account(id),action=input.action;
 const previous=o.staff.find(p=>p.id===c.successor);
 let event,notice,entry;
 if(action==='policy'){
  requireThat(owner(g),'Organization Owner required.');
  const {mode}=input;
  requireThat(['privileged','all','selected'].includes(mode),'Choose a valid policy.');
  const roles=mode==='selected'?input.roles:[],people=mode==='selected'?input.people:[];
  requireThat(Array.isArray(roles)&&Array.isArray(people)&&roles.every(r=>typeof r==='string'&&Object.hasOwn(roleNames(o),r))&&
   people.every(staff=>o.staff.some(p=>p.id===staff))&&(mode!=='selected'||roles.length+people.length),'Choose valid roles or users.');
  await confirm(security,id,input.code);
  const before=policy(c);c.mfaPolicy={mode,roles:[...new Set(roles)],people:[...new Set(people)]};
  event='MFA policy changed to '+mode;
  log(state,o,id,event,JSON.stringify({before,after:c.mfaPolicy}));
 }else{
  const old=c.transfer;
  const newRequest=action==='transfer'||action==='recovery';
  let t=old;
  if(newRequest){
   const recovery=action==='recovery';
   requireThat(recovery?access.owner&&previous:owner(g),'Ownership action unavailable.');
   requireThat(!old||old.expires<=now,'Resolve the pending ownership request first.');
   const target=o.staff.find(p=>p.id===input.target);
   requireThat(target&&parties(o,c,g,id).some(p=>p.id===target.id)&&await security.enrolled(o,target,c.links?.['u'+target.id]),'Choose another enabled administrator with enrolled MFA.');
   const reason=String(input.reason||'').trim(),evidence=String(input.evidence||'').trim();
   if(recovery)requireThat(reason.length>=10&&reason.length<=500&&evidence.length>=3&&evidence.length<=200&&input.confirmed===true,'Review the authority to act and provide a reason and evidence reference.');
   await confirm(security,id,input.code);
   t={type:action,key:randomUUID(),target:target.id,to:target.name,binding:personKey(target,c),
    from:previous?.name||'Platform Owner',source:c.successor||null,initiator:actor,
    legacyStaff:!previous?g?.staffId:undefined,created:now,expires:now+duration,
    ...(recovery?{reason,evidence}:{})};
   c.transfer=t;event='requested';
  }else{
   requireThat(old&&old.key===input.key&&old.expires>now&&old.source===(c.successor||null),'This request expired or changed.');
   if(action==='cancel'){
    requireThat(access.owner||owner(g)&&old.type!=='recovery','Only an authorized owner can cancel.');
    await confirm(security,id,input.code);event='cancelled';
   }else{
    const target=o.staff.find(p=>p.id===old.target);
    requireThat(['accept','decline'].includes(action)&&g?.staffId===old.target&&actor!==old.initiator&&eligible(o,target,c)&&personKey(target,c)===old.binding,'Only the named administrator can respond.');
    await confirm(security,id,input.code);
    if(action==='accept'){
     if(old.legacyStaff){
      const linked=o.staff.find(p=>p.id===old.legacyStaff);
      if(linked)linked.entraVerified=false;
     }
     if(old.type==='recovery'&&previous){
      previous.disabled=true;previous.entraVerified=false;previous.roles=['staff'];delete previous.accessRole;
     }
     c.successor=target.id;event='accepted';
    }else event='declined';
   }
   delete c.transfer;
  }
  entry={at:now,actor,action:event,type:t.type,key:t.key,from:t.from,to:t.to,source:t.source,target:t.target,reason:t.reason,evidence:t.evidence};
  (c.ownershipHistory??=[]).push(entry);
  event='Ownership '+t.type+' '+event;
  log(state,o,id,event,JSON.stringify({...entry,reason:undefined,evidence:undefined}));
  const target=o.staff.find(p=>p.id===t.target);
  notice={name:o.name,event,to:[previous?.email||(!t.source?security.ownerMail:null),target?.email,security.ownerMail&&t.type==='recovery'?security.ownerMail:null]};
 }
 (state.platformLog??=[]).push({at:now,actor,action:event,org:o.id});
 await storage.write('state.json',Buffer.from(JSON.stringify(state)),revision);
 if(notice)return security.notifyOwnership(notice);
 return {ok:true};
}
