import {randomBytes,createHash} from 'node:crypto';
import {defaults,next,accepted,queue,recordLogin} from './public/activation.js';
import {ordinary} from './public/roles.js';
import {Conflict} from './storage.js';
import {BadRequest} from './records.js';
const digest=s=>createHash('sha256').update(s).digest('hex');
import {enabled,method,methods,local} from './public/methods.js';
const identity=p=>local(p)?'local/'+p.localId:[p.entra?.tenantId,p.entra?.objectId].join('/').toLowerCase();
const valid=(p,o)=>enabled(p,o)&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(p.email||'');
function entry(b,p){
 const k='u'+p.id;
 if(b.rows[k]?.identity!==identity(p))b.rows[k]={identity:identity(p)};
 const r=b.rows[k];
 if(!r.first){
  const times=[r.last,...(r.history||[]).map(h=>h.at)].filter(t=>Number.isFinite(t)&&t>0);
  if(times.length){recordLogin(r,Math.min(...times));r.last=Math.max(...times)}
 }
 return r;
}
export function invitations({storage,origin,deliver,clock=Date.now}){
 async function change(o,fn){
  const key='activation/'+o.id;
  for(let attempt=0;;attempt++){
   const old=await storage.read(key), b=old?JSON.parse(old.bytes):{rows:{},settings:{...defaults,auto:o.autoInviteDefault===true}};
   const before=JSON.stringify(b),result=fn(b),after=JSON.stringify(b);
   if(before===after)return result;
   try{await storage.write(key,Buffer.from(after),old?.revision??null);return result}
   catch(e){if(!(e instanceof Conflict)||attempt>=6)throw e}
  }
 }
 function sync(b,o,self=()=>false){
  for(const p of o.staff){
   const r=entry(b,p),ok=!!valid(p,o);
   if(!self(p)&&(p.initialInvite??b.settings.auto)&&ok&&!r.enabled&&!r.sent&&!r.failed)queue(r,clock());
   if(!ok||self(p)){delete r.queued;delete r.links}
   r.enabled=ok;
  }
 }
 const login=(o,p,at,provider,mfa)=>change(o,b=>{
  const r=entry(b,p);
  if(!r.history?.some(h=>h.at===at))r.history=[{at,provider,mfa},...(r.history||[])].slice(0,100);
  recordLogin(r,at);
 });
 async function manage(o,grant,input,owner,actor={}){
  const self=p=>p.id===grant.staffId||!!(actor.email&&p.email?.toLowerCase()===actor.email.toLowerCase());
  const admin=['owner','admin'].includes(grant.role),directory=grant.grants.includes('directory');
  const people=o.staff.filter(p=>admin||!directory||ordinary(p)&&identity(p)!==identity({entra:owner}));
  return change(o,b=>{
   sync(b,o,self);
   let count=0;
   if(input){
    if(!directory)throw new BadRequest('Directory access required.');
    if(input.settings){
     const {rate,expiry,auto,remind,escalate}=input.settings;
     if(!admin||![rate,expiry].every(Number.isInteger)||rate<1||rate>60||expiry<1||expiry>30||
      ![auto,remind,escalate].every(x=>typeof x==='boolean'))throw new BadRequest('Invalid settings or permission.');
     b.settings={rate,expiry,auto,remind,escalate};
    }else{
     if(!Array.isArray(input.ids)||!deliver)throw new BadRequest('Email service unavailable.');
     const ids=new Set(input.ids);
     for(const p of people)if(!self(p)&&ids.has(p.id)&&valid(p,o)&&queue(entry(b,p),clock()))count++;
    }
   }
   return {count,settings:b.settings,rows:Object.fromEntries(people.map(p=>{
    const {identity,links,lease,...r}=entry(b,p);
    return [p.id,directory?{...r,self:self(p)}:{first:r.first,last:r.last}];
   }))};
  });
 }
 async function open(o,token){
  return change(o,b=>{
   for(const p of o.staff){
    const r=b.rows['u'+p.id],now=clock();
    if(valid(p,o)&&r?.identity===identity(p)&&r.links?.some(l=>l.hash===digest(token)&&l.until>now)){
     r.clicked||=now;r.lastClick=now;return local(p)?{method:method(p)}:p.entra.tenantId;
    }
   }
  });
 }
 const current=async id=>JSON.parse((await storage.read('state.json'))?.bytes||'{}').organizations?.find(o=>o.id===id&&!o.removed);
 async function run(id){
  if(!deliver)return;
  for(let i=0;i<60;i++){
   const o=await current(id);if(!o)return;
   const task=await change(o,b=>{
    sync(b,o);
    const now=clock();
    b.times=(b.times||[]).filter(t=>now-t<60000);
    if(b.times.length>=b.settings.rate)return;
    for(const p of o.staff){
     const r=entry(b,p);
     if(!r.enabled||r.lease>now||p.pauseUntil>=new Date(now+3600000).toISOString().slice(0,10))continue;
     let job=next(r,b.settings,now);if(!job)continue;
     if(job==='manager'&&b.settings.escalate&&now-r.sent>=7*86400000&&!r.officer&&!valid(o.staff.find(x=>x.id===p.manager),o))job='officer';
     const alert=['manager','officer'].includes(job);
     const target=alert?o.staff.find(x=>x.id===p[job]):p;
     if(!valid(target,o)||alert&&target===p||job==='officer'&&!target.roles?.includes('compliance')){
      r.blocked='Missing or inactive '+job;
      continue;
     }
     delete r.blocked;
     r.lease=now+120000;r.attempted=now;b.times.push(now);
     const token=randomBytes(32).toString('hex');
     if(!alert)r.links=[...(r.links||[]).filter(l=>l.until>now),{hash:digest(token),until:now+b.settings.expiry*86400000}];
     return {p,target,job,alert,token,lease:r.lease,expiry:b.settings.expiry};
    }
   });
   if(!task)return;
   const {p,target,job,alert,token,expiry}=task;
   let ok=false;
   try{
    const latest=await current(id),person=latest?.staff.find(x=>x.id===p.id),recipient=latest?.staff.find(x=>x.id===target.id);
    if(!valid(person,latest)||!valid(recipient,latest)||identity(person)!==identity(p)||recipient.email!==target.email||
     identity(recipient)!==identity(target)||alert&&person[job]!==recipient.id||job==='officer'&&!recipient.roles?.includes('compliance'))continue;
    if(!await change(o,b=>{const r=b.rows['u'+p.id];return r&&!r.first&&r.lease===task.lease}))continue;
    await deliver({to:[target.email],subject:alert?'Outstanding staff activation':job==='Invitation'?'Welcome to Staff Acknowledgments':'Reminder to activate your account',
     text:alert?p.name+' has not signed in to Staff Acknowledgments for '+o.name+'. Please follow up.':
     'Hello '+p.name+',\n\nUse '+methods[method(p)]+' for '+o.name+' (organisation code '+o.id+')'+(method(p)==='password'?'. For first access, choose Set or reset password':'')+'. Sign in'+' within '+expiry+' days.\n'+origin+'/activate/'+id+'/'+token+'\n\nOpening this link is recorded. Activation requires a successful sign-in.'});
    ok=true;
   }catch{}finally{
    await change(o,b=>{
     const r=b.rows['u'+p.id];if(r?.lease!==task.lease)return;
     delete r.lease;
     if(r.first)return;
     if(ok){accepted(r,job,clock(),expiry);r.attempts=0;r.retry=0}
     else{
      r.links=r.links?.filter(l=>l.hash!==digest(token));
      r.attempts=(r.attempts||0)+1;r.retry=clock()+900000*2**(r.attempts-1);
      if(r.attempts>=4){r.retryJob=job;r.failed=true;delete r.queued}
     }
    });
   }
  }
 }
 return {manage,open,login,run};
}
