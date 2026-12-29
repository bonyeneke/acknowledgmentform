import {createHash,randomUUID} from 'node:crypto';
import {select,summary,build,snapshot,reference} from './public/evidence.js';
import {fileKey,BadRequest,needsFile} from './records.js';
import {Conflict} from './storage.js';
const digest=x=>createHash('sha256').update(x).digest('hex');
const actor=i=>i.tenantId+'/'+i.objectId;
const eventHash=e=>digest(JSON.stringify(e));
function append(events,id,action,change){
 const e={at:Date.now(),actor:actor(id),action,change,prev:events.at(-1)?.hash||''};
 events.push({...e,hash:eventHash(e)});
}
export function intact(events){
 return events.every(({hash,...e},i)=>e.prev===(events[i-1]?.hash||'')&&hash===eventHash(e));
}
const ledger=(state,id)=>((state.audit||={})['o'+id]||=[]);
export function log(state,o,id,action,change){append(ledger(state,o.id),id,action,change)}
export async function source(storage,o,d){
 if(d.kind==='statement')return Buffer.from(d.statement);
 if(!needsFile(d))return null;
 return (await storage.read(fileKey(o.id,d.id)))?.bytes;
}
export async function changes(state,organizations,identity,storage,migration=false){
 for(const o of organizations){
  const old=state.organizations.find(x=>x.id===o.id);
  const track=(action,change)=>log(state,o,identity,action,JSON.stringify(change));
  if(!old)track(migration?'Migration':'Organisation created',o.name);
  for(const field of ['name','removed','notificationSettings','signInMethods','customRoles','entraSettings']){
   if(JSON.stringify(old?.[field])!==JSON.stringify(o[field]))track(field,[old?.[field],o[field]]);
  }
  for(const p of o.staff){
   const prior=old?.staff.find(x=>x.id===p.id);
   const delta={};
   for(const k of ['name','email','department','roles','accessRole','manager','officer','pauseUntil','disabled','signIn','entraVerified','entra'])
    if(JSON.stringify(prior?.[k])!==JSON.stringify(p[k]))delta[k]=[prior?.[k],p[k]];
   if(Object.keys(delta).length)track(prior?'Staff updated':'Staff created',[p.id,delta]);
  }
  const fingerprints=new Map();
  for(const d of o.docs){
   const prev=old?.docs.find(x=>x.id===d.id);
   if(!prev||prev.archived!==d.archived)track(!prev?(migration?'Imported':'Published'):d.archived?'Archived':'Restored',[d.id,d.title,d.version]);
  }
  const existing=new Set(old?.assignments.map(a=>a.staff+'/'+a.doc));
  for(const a of o.assignments){
   if(existing.has(a.staff+'/'+a.doc))continue;
   if(migration){delete a.snapshot;delete a.sourceHash;delete a.provider;delete a.account;a.imported=true;continue}
   a.snapshot=snapshot(o,a.staff);
   const d=o.docs.find(x=>x.id===a.doc);
   if(!fingerprints.has(d.id)){const file=await source(storage,o,d);fingerprints.set(d.id,file?digest(file):null)}
   a.sourceHash=fingerprints.get(d.id);
   track('Assignment',[a.staff,a.doc,a.snapshot,a.due,a.sourceHash]);
  }
 }
 return {...state,organizations}
}
const read=async(storage,key)=>{const r=await storage.read(key);return {value:r?JSON.parse(r.bytes):{trail:[],packs:[],days:90},rev:r?.revision??null}};
const binding=p=>p?.entraVerified&&(p.localId?'local/'+p.localId:p.entra?.tenantId+'/'+p.entra?.objectId);
export function delegated(state,o,g){
 const s=state.delegations?.['o'+o.id]?.['u'+g.staffId];
 const p=o.staff.find(p=>p.id===g.staffId);
 return s&&s.until>Date.now()&&s.binding===binding(p)?s:null;
}
export async function evidence({state,revision,o,g,id,storage,input,send,mail,activation}){
 const admin=['owner','admin'].includes(g.role),scope=admin?{}:delegated(state,o,g);
 const key='evidence/'+o.id,{value:b,rev}=await read(storage,key);
 const save=()=>storage.write(key,Buffer.from(JSON.stringify(b)),rev);
 const action=input.action;
 const refuse=()=>send(403,{error:'Evidence access unavailable or expired.'});
 const audit=ledger(state,o.id);
 if(!intact(audit)||!intact(b.trail))throw new BadRequest('Audit history failed integrity checks.');
 const logAccess=(name,value)=>append(b.trail,id,name,JSON.stringify(value));
 if(action==='grant'&&admin){
  const p=o.staff.find(p=>p.id===input.staff);
  if(!p||!input.revoke&&(!binding(p)||!Number.isSafeInteger(input.until)||input.until<=Date.now()))throw new BadRequest('Select an enabled Entra account and a future expiry.');
  const grants=((state.delegations||={})['o'+o.id]||={});
  const rule={staff:p.id,binding:binding(p),doc:input.doc||'',department:input.department||'',until:input.until,details:input.details===true,download:input.download===true};
  if(input.revoke)delete grants['u'+p.id];else grants['u'+p.id]=rule;
  log(state,o,id,input.revoke?'Auditor revoked':'Auditor authorised',JSON.stringify(rule));
  return send(200,{revision:await storage.write('state.json',Buffer.from(JSON.stringify(state)),revision)});
 }
 if(!scope&&action!=='certificate')return refuse();
 if(action==='retention'&&admin){
  if(!Number.isInteger(input.days)||input.days<1||input.days>3650)throw new BadRequest('Choose 1 to 3650 days.');
  logAccess('Retention changed',[b.days,input.days]);b.days=input.days;await save();return send(200,{ok:true})
 }
 if(action==='list'){
  const rows=select(o,{},scope);
  logAccess('Viewed evidence',scope);await save();
  return send(200,{until:scope.until,rows:await summary(o,rows),download:admin||scope.download,details:admin||scope.details,
   ...(admin?{grants:Object.values(state.delegations?.['o'+o.id]||{}),days:b.days,packs:b.packs.filter(x=>x.expires>Date.now()),events:[...audit,...b.trail].sort((a,b)=>b.at-a.at).slice(0,50)}:{})});
 }
 if(action==='archive'&&admin){
  const record=b.packs.find(p=>p.key===input.key&&p.expires>Date.now());
  if(!record)return refuse();
  const file=await storage.read(record.key);
  if(!file||digest(file.bytes)!==record.hash)throw new BadRequest('Archive integrity check failed.');
  logAccess('Archive downloaded',record.key);await save();return send(200,file.bytes);
 }
 if(!['certificate','generate'].includes(action))return refuse();
 const personal=action==='certificate';
 if(!personal&&!admin&&!scope.download)return refuse();
 if(personal&&!g.staffId)return refuse();
 const f=personal?{staff:g.staffId,doc:input.doc,format:'certificate',certificates:true}:input.filters||{};
 if(!personal&&!['zip','xlsx','pdf','csv'].includes(f.format))throw new BadRequest('Unsupported format.');
 f.details=!!f.details&&(admin||!!scope?.details);
 const rows=select(o,f,personal?{}:scope);
 if(!rows.length||personal&&(rows.length!==1||rows[0].status!=='Complete'))return refuse();
 const events=admin&&!personal&&!f.department&&!f.staff&&!f.doc&&!f.from&&!f.to&&!f.status?[...audit,...b.trail]:[];
 const book=admin&&!personal?await activation.manage(o,g,null,{}):{};
 const mark='Confidential / '+(personal?'Personal copy':admin?'Administration':'Auditor')+' / '+(g.staffId||g.role);
 let output;try{output=Buffer.from(await build(o,rows,f,{mark,read:d=>source(storage,o,d),trail:events,
  mail:admin&&!personal&&mail?await (mail.evidenceHistory||mail.history)(o.id):[],activation:book.rows||{}}));}catch(error){if(/^(Source integrity mismatch|Select fewer originals)/.test(error.message))throw new BadRequest(error.message);throw error}
 const latest=await storage.read('state.json');
 if(latest?.revision!==revision||!personal&&!admin&&scope.until<=Date.now())throw new Conflict('Access or records changed. Refresh evidence.');
 const hash=digest(output);
 logAccess(personal?'Certificate issued':'Export generated',{filters:f,hash});
 if(admin&&f.format==='zip'){
  const path='pack/'+o.id+'/'+randomUUID();
  const at=Date.now();
  b.packs.unshift({key:path,at,expires:at+b.days*86400000,hash,count:rows.length});
  const version=await storage.write(path,output,null);
  try{await save()}catch(e){await storage.write(path,Buffer.from('Discarded'),version);throw e}
 }else await save();
 return send(200,output);
}
export async function purge(storage){
 const state=await storage.read('state.json');if(!state)return;
 for(const o of JSON.parse(state.bytes).organizations){
  const key='evidence/'+o.id,{value:b,rev}=await read(storage,key);
  const expired=b.packs.filter(p=>p.expires<=Date.now());if(!expired.length)continue;
  for(const p of expired){const file=await storage.read(p.key);if(file)await storage.write(p.key,Buffer.from('Expired'),file.revision)}
  b.packs=b.packs.filter(p=>!expired.includes(p));await storage.write(key,Buffer.from(JSON.stringify(b)),rev);
 }
}
