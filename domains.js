import {Resolver} from 'node:dns/promises';
import {domainToASCII} from 'node:url';
import {randomBytes} from 'node:crypto';
import {BadRequest} from './records.js';

const day=86400000;
const insist=(ok,message)=>{if(!ok)throw new BadRequest(message)};
const shared=('gmail.com googlemail.com yahoo.com yahoo.co.uk yahoo.co.in yahoo.ca yahoo.fr yahoo.de yahoo.com.au yahoo.co.jp yahoo.com.br yahoo.es yahoo.it ymail.com rocketmail.com aol.com aim.com outlook.com outlook.co.uk outlook.fr outlook.de hotmail.com hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es hotmail.ca live.com live.co.uk live.ca msn.com icloud.com mac.com me.com proton.me protonmail.com protonmail.ch pm.me mail.com email.com gmx.com gmx.net gmx.de web.de yandex.ru yandex.com mail.ru qq.com 163.com 126.com zoho.com fastmail.com hey.com tutanota.com tuta.com hushmail.com btinternet.com sky.com virginmedia.com comcast.net').split(' ');
const temporary='mailinator.com yopmail.com guerrillamail.com guerrillamail.net guerrillamail.org 10minutemail.com 10minutemail.net temp-mail.org tempmail.com throwawaymail.com trashmail.com sharklasers.com getnada.com dispostable.com maildrop.cc'.split(' ');
export function domain(value){
 const raw=String(value||'').trim().toLowerCase().replace(/\.$/,'');
 if(!/^[\p{L}\p{N}\p{M}.-]+$/u.test(raw))return '';
 const d=domainToASCII(raw);
 if(!d||d.length>235||!d.includes('.')||!/[a-z]/.test(d.split('.').at(-1)))return '';
 return d.split('.').every(l=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))?d:'';
}
export const mailbox=email=>domain(email?.split('@').at(-1));
const covers=(d,s)=>d===s||d.endsWith('.'+s);
export function kind(state,d){
 if(!d)return 'invalid';
 if(shared.some(s=>covers(d,s)))return 'public';
 if(temporary.some(s=>covers(d,s)))return 'disposable';
 const rules=state.domainRules||[];
 return rules.find(r=>covers(d,r.domain))?.kind||'corporate';
}
const claims=(state,o)=>state.controls?.['o'+o.id]?.domains||[];
const valid=(c,now)=>!!c.verified&&c.expires>now;
export function findVerified(state,d,now=Date.now()){
 if(kind(state,d)!=='corporate')return;
 for(const org of state.organizations){
  const claim=claims(state,org).find(c=>c.domain===d&&valid(c,now));
  if(claim)return {org,claim};
 }
}
export function suggestion(state,id,access){
 if(!id.mfa||!id.email||!(id.independent||id.bootstrap))return;
 const match=findVerified(state,mailbox(id.email));if(!match)return;
 const {org,claim}=match;
 if(org.removed||access.memberships[org.id]||!org.signInMethods?.includes('password')||
    org.staff.some(p=>p.email?.toLowerCase()===id.email)||
    state.requests?.some(r=>r.org===org.id&&r.actor===id.tenantId+'/'+id.objectId&&r.status==='pending'))return;
 return {id:org.id,name:org.name,domain:claim.domain,instant:!!claim.instant};
}
export function listDomains(state,o,privateView=false){
 return claims(state,o).map(c=>({domain:c.domain,expires:c.expires,instant:!!c.instant,
  status:kind(state,c.domain)!=='corporate'?'restricted':c.expires<=Date.now()?'expired':c.verified?'verified':'pending',
  ...(privateView?{host:'_acknowledgments.'+c.domain,value:c.value}:{})}));
}
export const providers=state=>({shared,temporary,rules:state.domainRules||[]});
async function resolve(host){
 const resolver=new Resolver({timeout:3000,tries:2});
 return resolver.resolveTxt(host+'.');
}
export async function proof(c,lookup=resolve){
 let answers;
 try{answers=await lookup('_acknowledgments.'+c.domain)}
 catch{throw new BadRequest('TXT lookup failed. Check the host and allow time for DNS changes, then retry.')}
 insist(answers.some(parts=>parts.join('')===c.value),'TXT value not found. Check the record and retry after DNS propagation.');
}
export async function manageDomain({state,o,input,platform,isOwner,id,security,lookup}){
 const {action}=input,d=domain(input.domain);
 insist(d,'Enter a domain such as company.co.uk without a URL, email address or wildcard.');
 const step=async()=>insist(id.mfa&&await security.confirm(id,input.code),'Enter a fresh authenticator code.');
 if(action==='domainRule'){
  insist(platform&&['public','disposable','reset'].includes(input.kind),'Platform owner required.');
  insist(![...shared,...temporary].some(x=>covers(d,x)),'Built-in provider protections cannot be removed.');
  await step();
  const rules=(state.domainRules||[]).filter(r=>r.domain!==d);
  if(input.kind!=='reset')rules.push({domain:d,kind:input.kind});
  state.domainRules=rules.sort((a,b)=>b.domain.length-a.domain.length);
  // A blocked claim must not silently reactivate after policy changes.
  for(const org of state.organizations)for(const c of claims(state,org)){
   if(kind(state,c.domain)!=='corporate'){delete c.verified;c.instant=false;c.expires=0}
  }
  return 'Domain rule '+input.kind+' · '+d;
 }
 const override=action==='domainRelease';
 insist(o&&(override?platform:isOwner&&!o.removed),'Organization owner required.');
 const control=state.controls['o'+o.id]??={};
 const list=control.domains??=[];
 const c=list.find(x=>x.domain===d);
 if(override||action==='domainRemove'){
  insist(c,'Domain not found.');
  await step();
  control.domains=list.filter(x=>x!==c);
  return (override?'Platform released ':'Removed ')+d;
 }
 insist(kind(state,d)==='corporate','Public and disposable email domains cannot be claimed.');
 const now=Date.now();
 const match=findVerified(state,d,now);
 insist(!match||match.org.id===o.id,'This exact domain has already been verified by another organization.');
 if(action==='domainStart'){
  insist(!c||c.expires<=now,'Use the existing verification record.');
  insist(c||list.length<40,'Remove an unused domain first.');
  const challenge={domain:d,value:'ack-verify='+randomBytes(32).toString('hex'),expires:now+7*day};
  if(c)list.splice(list.indexOf(c),1,challenge);else list.push(challenge);
  return 'Verification requested · '+d;
 }
 insist(c&&c.expires>now,'Generate a new verification record.');
 if(action==='domainVerify'){
  await proof(c,lookup);
  insist(c.expires>Date.now(),'Verification expired. Generate a new record.');
  c.verified=Date.now();c.expires=c.verified+90*day;
  return 'DNS verified · '+d;
 }
 insist(action==='domainMode'&&valid(c,now)&&typeof input.instant==='boolean','Verify the domain first.');
 await step();
 if(input.instant)await proof(c,lookup);
 c.instant=input.instant;
 return (c.instant?'Enabled direct joining · ':'Required approval · ')+d;
}
export const nameKey=text=>String(text||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
function stem(label){
 return nameKey(label).normalize('NFKD').replace(/\p{M}/gu,'').replace(/&/g,' and ')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\b(limited|ltd|incorporated|inc|plc|llc|llp|corp|corporation|gmbh)$/,'').replace(/ /g,'');
}
export function similar(state,label,exclude){
 const key=stem(label);
 if(!key)return [];
 const labels=[...state.organizations.map(o=>o.name),...(state.requests||[]).filter(r=>r.type==='create'&&r.status==='pending'&&r.key!==exclude).map(r=>r.label)];
 return labels.filter(x=>{
  const other=stem(x);
  if(key===other)return true;
  if(Math.min(key.length,other.length)<6||Math.abs(key.length-other.length)>1)return false;
  let i=0;while(i<key.length&&key[i]===other[i])i++;
  return key.slice(i+Number(key.length>=other.length))===other.slice(i+Number(other.length>=key.length));
 }).slice(0,5);
}
export function checkNames(state,organizations){
 const pending=new Set((state.requests||[]).filter(r=>r.type==='create'&&r.status==='pending').map(r=>nameKey(r.label)));
 for(const o of organizations){
  const old=state.organizations.find(x=>x.id===o.id);
  if(old?.name===o.name)continue;
  const key=nameKey(o.name);
  insist(key&&!pending.has(key)&&!organizations.some(x=>x.id!==o.id&&nameKey(x.name)===key),'Choose a different organization name. This name is already in use or awaiting approval.');
 }
}
