import {createHmac,randomBytes,randomInt,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {seal,unseal,cookie,setCookie,sessionCookie,redirect} from './auth.js';
import {enabled,method,local} from './public/methods.js';
import {BadRequest} from './records.js';
import {canRegister,register} from './platform.js';
import {Conflict} from './storage.js';
const derive=promisify(scrypt);
const same=(a,b)=>a.length===b.length&&timingSafeEqual(a,b);
const minute=60000;
const random=()=>randomBytes(24).toString('base64url');
const sealUntil=8640000000000000;
const encode32=buf=>{
 let out='',bits=0,n=0;
 for(const byte of buf){n=(n<<8)|byte;bits+=8;while(bits>=5){bits-=5;out+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(n>>>bits)&31]}}
 return out;
};
export function authenticator(key,step){
 const msg=Buffer.alloc(8);msg.writeBigUInt64BE(BigInt(step));
 const h=createHmac('sha1',key).update(msg).digest();
 return String((h.readUInt32BE(h[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
}
export function hybrid({env,storage,deliver,entra,clock=Date.now}){
 const origin=new URL(env.APP_ORIGIN).origin;
 if(!origin.startsWith('https://')||!/^[a-f0-9]{64}$/i.test(env.SESSION_KEY||''))throw Error('Set HTTPS APP_ORIGIN and SESSION_KEY.');
 const key=Buffer.from(env.SESSION_KEY,'hex');
 const vaultKey=Buffer.from(env.AUTH_STORAGE_KEY||env.SESSION_KEY,'hex');
 if(vaultKey.length!==32)throw Error('Invalid AUTH_STORAGE_KEY.');
 const mac=s=>createHmac('sha256',vaultKey).update(s).digest('hex');
 const ownerMail=env.LOCAL_OWNER_EMAIL?.trim().toLowerCase();
 const ownerKey=ownerMail&&mac('owner/'+ownerMail);
 const ttl=3600;
 const account=id=>id.tenantId+'/'+id.objectId;
 const path=id=>'security/'+mac(account(id));
 const load=async k=>{
  const row=await storage.read(k);
  return {rec:row?JSON.parse(row.bytes):{},rev:row?.revision??null};
 };
 const put=(k,r,v)=>storage.write(k,Buffer.from(JSON.stringify(r)),v);
 const raw=req=>unseal(key,sessionCookie,cookie(req,sessionCookie));
 const outCookie=id=>setCookie(sessionCookie,seal(key,sessionCookie,id),Math.floor((id.expires-clock())/1000));
 const state=async()=>JSON.parse((await storage.read('state.json'))?.bytes||'{}');
 async function find(org,email){
  if(ownerMail&&org==='@owner'&&ownerMail===email)return {bootstrap:true,local:true,tenantId:'local-owner',objectId:ownerKey,provider:'password',email,org};
  const db=await state();
  if(org==='@account'){
   const a=db.accounts?.find(a=>a.email===email);
   return a&&{independent:true,local:true,org,email,tenantId:'account',objectId:a.id,provider:'password'};
  }
  const o=db.organizations?.find(x=>x.id===org);
  const links=db.controls?.['o'+org]?.links;
  const linked=o?.staff.find(p=>links?.['u'+p.id]&&enabled(p,o)&&p.email?.toLowerCase()===email);
  if(linked){
   const accountId=links['u'+linked.id];
   if(accountId==='local-owner/'+ownerKey&&email===ownerMail)return find('@owner',email);
   if(db.accounts?.some(a=>a.email===email&&accountId==='account/'+a.id))return find('@account',email);
  }
  const p=o?.staff.find(p=>!links?.['u'+p.id]&&local(p)&&enabled(p,o)&&p.email.toLowerCase()===email);
  return p&&{local:true,org,staff:p.id,email,tenantId:'local-'+org,objectId:p.localId,provider:method(p)};
 }
 async function identify(req){
  const session=raw(req);
  if(!session)return null;
  if(!session.local){
   const id=entra?.identify(req);if(!id)return null;
   return {...id,mfa:session.mfa===true,personalMfa:!!(await load(path(id))).rec.personalMfa};
  }
  const current=await find(session.org,session.email);
  if(!current||current.objectId!==session.objectId)return null;
  const {rec}=await load(path(session));
  if(session.version!==rec.version||session.issued<=(rec.revoked||0))return null;
  return {...session,personalMfa:!!rec.personalMfa};
 }
 async function limit(name,max,span){
  const k='throttle/'+mac(name);
  for(let i=0;i<4;i++){
   const {rec,rev}=await load(k);
   const times=(rec.times||[]).filter(t=>t>clock()-span);
   if(times.length>=max)return false;
   try{await put(k,{times:[...times,clock()]},rev);return true}catch(e){if(!(e instanceof Conflict))throw e}
  }
  return false
 }
 async function passwordHash(password,salt){
  return derive(password,salt,64,{N:131072,r:8,p:1,maxmem:192*1024*1024});
 }
 async function matches(email){
  // Explicit staff invitations bypass discovery. Keep the owner route server-side.
  if(ownerMail&&email===ownerMail)return [{org:'@owner',provider:'password'}];
  const rows=[];
  const db=await state();
  if(db.accounts?.some(a=>a.email===email))rows.push({org:'@account',name:'My workspaces',provider:'password'});
  for(const o of db.organizations||[]){
   const p=o.staff.find(p=>!db.controls?.['o'+o.id]?.links?.['u'+p.id]&&enabled(p,o)&&p.email?.trim().toLowerCase()===email&&(local(p)||entra));
   if(p)rows.push({org:o.id,name:o.name,provider:method(p),...(local(p)?{}:{tenant:o.entraSettings.tenantId.toLowerCase()})});
  }
  return rows;
 }
 async function discover(email,input,send){
  if(email.length>254||!/^\S+@\S+\.\S+$/.test(email))return send(400,{error:'Enter a valid work email.'});
  const rows=await matches(email);
  if(rows.length<2){
   const row=rows[0];
   // Do not return a firm name or local identifier before mailbox verification.
   return send(200,{provider:row?.provider||'password',tenant:row?.tenant});
  }
  const k='selection/'+mac(email),{rec,rev}=await load(k);
  if(input.code!==undefined){
   if(!rec.value||rec.expires<=clock()||rec.tries>=5||!same(Buffer.from(rec.value),Buffer.from(mac(k+'/'+String(input.code).trim())))){
    if(rec.value&&rec.tries<5)await put(k,{...rec,tries:rec.tries+1},rev);
    return send(401,{error:'Invalid or expired verification code. Try again or request a new code.'});
   }
   await put(k,{sent:rec.sent},rev);
   return send(200,{choices:rows});
  }
  if(!deliver)return send(503,{error:'Use your invitation or sign in using an organisation code.'});
  if(!rec.sent||clock()-rec.sent>=minute){
   if(!await limit('selection-mail/'+k,5,15*minute))return send(429,{error:'Please try again later.'});
   const code=String(randomInt(10000000,100000000));
   await put(k,{sent:clock(),expires:clock()+10*minute,tries:0,value:mac(k+'/'+code)},rev);
   try{await deliver({to:[email],subject:'Verify your work email',text:'Your organisation selection code is '+code+'. It expires in 10 minutes. Do not share it.'})}
   catch{console.error('Selection email was not confirmed.')}
  }
  return send(200,{verify:true});
 }
 let busy=0;
 async function route(req,res,url,body,send){
  const action=url.pathname.slice('/auth/'.length);
  if(action==='logout'){
   if(req.method!=='POST'||req.headers.origin!==origin){
    res.writeHead(403,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
    return res.end('<h1>Sign out could not be completed</h1><p>Your session may still be active. <a href="/">Reopen the app</a> and try again. If this continues, check the configured app address.</p>');
   }
   const id=raw(req);
   if(id?.local){
    const k=path(id),{rec,rev}=await load(k);rec.revoked=clock();await put(k,rec,rev);
   }
   return redirect(res,'/signin.html',[setCookie(sessionCookie,'',0),setCookie('__Host-ack-login','',0)]);
  }
  if(!['discover','code','password','reset','otp','factor','enrol'].includes(action)){
   if(entra)return entra.route(req,res,url);
   return send(404,{error:'Microsoft sign-in is not configured.'});
  }
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-acknowledgment-request']!=='1')return send(403,{error:'Open the sign-in page.'});
  const input=await body(req,4096);
  const link=action==='otp'&&input.ticket?unseal(key,'email-login',input.ticket):null;
  if(link){input.org=link.org;input.code=link.code}
  const email=String(input.email||'').trim().toLowerCase(),org=String(input.org||'').trim();
  const factor=action==='factor'||action==='enrol';

  const nope=()=>send(401,{error:'Sign-in failed. Check the organisation, method and credentials or request a new code.'});
  const wait=()=>send(429,{error:'Too many attempts. Please try again later.'});
  const generic=()=>send(200,{message:input.delivery==='link'?'If eligible, you will receive a sign-in link valid for 10 minutes.':'If eligible, check your inbox and spam for an eight-digit code. It expires in 10 minutes. Wait one minute before resending.'});
  if(!await limit('network/'+req.socket?.remoteAddress,150,minute))return wait();
  if(action==='otp'&&input.ticket&&(!link||link.email!==email))return nope();
  if(action==='discover')return discover(email,input,send);
  let selected=org;
  if(!factor&&!org&&email){
   const rows=await matches(email);
   if(rows.length===1)selected=rows[0].org;
  }
  const signup=org==='@signup'&&(action==='code'&&input.purpose==='reset'||action==='reset');
  let id=factor?await identify(req):selected?await find(selected,email):null;
  if(signup){
   const db=await state();
   if(!deliver||email.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)||email===ownerMail||
      db.accounts?.some(a=>a.email===email)||!canRegister(db,email))return action==='code'?generic():nope();
   id={tenantId:'account',objectId:mac('account/'+email),provider:'password',email};
  }
  if(!id){
   if(action==='code')console.info('[auth-mail] No eligible account. Check configured email and organisation.');
   return action==='code'?generic():nope();
  }
  const mailStatus=reason=>{console.info('[auth-mail]',reason);return generic()};
  const k=path(id),{rec,rev}=await load(k);
  if(action==='code'){
   const purpose=input.purpose;
   if(!['otp','reset'].includes(purpose)||id.provider!==(purpose==='reset'?'password':'otp')||!deliver)return mailStatus('Method unavailable or mail disabled');
   if(rec.sent>clock()-minute||!await limit('mail/'+k,5,15*minute))return mailStatus('Rate limited: one per minute and five per 15 minutes');
   const code=String(randomInt(10000000,100000000));
   rec.sent=clock();rec.challenge={purpose,value:mac(k+'/'+purpose+'/'+code),expires:clock()+10*minute,tries:0};
   await put(k,rec,rev);
   const byLink=purpose==='otp'&&input.delivery==='link';
   const subject=signup?'account registration':byLink?'sign-in link':purpose==='reset'?'password setup or reset':'sign-in';
   const text=byLink?'Open this link and confirm your work email to sign in.\n'+origin+'/signin.html#ticket='+seal(key,'email-login',{org:id.org,email,code,expires:rec.challenge.expires}):
    'Your '+subject+' code is '+code+'.';
   try{await deliver({to:[email],subject:'Staff Acknowledgments '+subject+(byLink||purpose==='reset'?'':' code'),
    text:text+'\nIt expires in 10 minutes. Do not share it. If you did not request this, ignore this email.'})}
   catch(error){
    const reason=/^(HTTP [0-9]{3}|Unconfirmed)$/.test(error.message)?error.message:'Gateway unavailable or timed out';
    return mailStatus('Delivery unconfirmed: '+reason);
   }
   console.info('[auth-mail]',purpose,'accepted by gateway');
   return generic()
  }
  if(action==='enrol'){
   if(rec.factor)return send(200,{enrolled:true});
   const seed=randomBytes(20),backup=randomBytes(16).toString('hex'),ticket=seal(key,'factor-setup',{backup,seed:seed.toString('hex'),account:k,issued:id.issued,expires:clock()+10*minute});
   const secret=encode32(seed);
   return send(200,{secret,ticket,backup,label:mac(k).slice(0,10)});
  }
  if(!await limit((factor?'factor/':'attempt/')+k,8,15*minute))return wait();
  const code=String(input.code||'').trim();
  if(action==='factor'){
   const setup=unseal(key,'factor-setup',input.ticket);
   const stored=unseal(vaultKey,k,rec.factor);
   if(!rec.factor&&(setup?.account!==k||setup.issued!==id.issued)||rec.factor&&!stored)return nope();
   const seed=Buffer.from((stored||setup).seed,'hex');
   const step=Math.floor(clock()/30000);
   const match=[step,step-1,step+1].find(n=>n>(rec.step||0)&&same(Buffer.from(code),Buffer.from(authenticator(seed,n))));
   if(!match){
    if(!rec.recovery||!same(Buffer.from(rec.recovery),Buffer.from(mac(k+'/backup/'+code))))return nope();
    delete rec.factor;delete rec.recovery;delete rec.step;
    await put(k,rec,rev);
    return send(200,{reenrol:true});
   }
   if(!rec.factor)rec.recovery=mac(k+'/backup/'+setup.backup);
   if(input.personal===true)rec.personalMfa=true;
   if(input.personal===false&&rec.factor)rec.personalMfa=false;
   rec.step=match;rec.factor||=seal(vaultKey,k,{seed:seed.toString('hex'),expires:sealUntil});
   await put(k,rec,rev);
   return send(200,{ok:true},{'Set-Cookie':outCookie({...raw(req),mfa:true})});
  }
  if(id.provider!==(action==='otp'?'otp':'password'))return nope();
  if(action==='otp'||action==='reset'){
   const c=rec.challenge;
   if(!c||c.purpose!==action||c.expires<=clock()||c.tries>=5)return nope();
   if(!same(Buffer.from(c.value),Buffer.from(mac(k+'/'+action+'/'+code)))){
    c.tries++;await put(k,rec,rev);return nope();
   }
   delete rec.challenge;
  }
  if(action==='password'||action==='reset'){
   const password=input.password;
   if(typeof password!=='string'||password.length<8||password.length>256)return send(400,{error:'Use a password of 8 to 256 characters.'});
   if(action==='password'&&!rec.hash)return nope();
   if(action==='reset'&&([...password].length<8||! /\p{L}/u.test(password)||! /\p{Nd}/u.test(password)))
    return send(400,{error:'Use at least 8 characters including a letter and a number.'});
   if(busy>=2)return wait();
   busy++;
   try{
    const salt=action==='reset'?random():rec.salt;
    const result=await passwordHash(password,salt);
    if(action==='reset'){
     rec.salt=salt;rec.hash=result.toString('hex');rec.version=random();
     if(signup){
      const name=String(input.name||'').trim();
      if(!name||name.length>150)return send(400,{error:'Enter your full name.'});
      await put(k,rec,rev);
      await register(storage,id,name);
      return send(200,{message:'Account created. Sign in to create or join a workspace.'});
     }
     await put(k,rec,rev);return send(200,{message:'Password saved. Sign in with the new password.'});
    }
    if(!same(result,Buffer.from(rec.hash,'hex')))return nope();
   }finally{busy--}
  }
  rec.version||=random();const issued=Math.max(clock(),(rec.revoked||0)+1);
  await put(k,rec,rev);
  const session={...id,issued,version:rec.version,expires:issued+ttl*1000,...(input.verify?{fresh:issued}:{})};
  return send(200,{ok:true},{'Set-Cookie':outCookie(session)});
 }
 async function verifyStorage(){
  const k='hybrid-key-id',marker=mac('Staff Acknowledgments authentication storage');
  const {rec,rev}=await load(k);
  if(!rev)await put(k,{marker},null);
  else if(rec.marker!==marker)throw Error('Authentication storage key mismatch.');
 }
 async function revoke(org,p){
  const k=path({tenantId:'local-'+org.id,objectId:p.localId});
  const {rec,rev}=await load(k);
  rec.version=random();delete rec.challenge;
  await put(k,rec,rev);
 }
 const localKey=(o,p)=>path({tenantId:'local-'+o.id,objectId:p.localId});
 async function enrolled(o,p,linked){
  const k=linked?'security/'+mac(linked):local(p)?localKey(o,p):path({tenantId:p.entra.tenantId.toLowerCase(),objectId:p.entra.objectId.toLowerCase()});
  return !!unseal(vaultKey,k,(await load(k)).rec.factor);
 }
 async function confirm(id,code){
  const k=path(id);
  if(!id.mfa||!await limit('factor/'+k,8,15*minute))return false;
  const {rec,rev}=await load(k),stored=unseal(vaultKey,k,rec.factor);
  if(!stored||typeof code!=='string'||!/^\d{6}$/.test(code))return false;
  const step=Math.floor(clock()/30000);
  const match=[step,step-1,step+1].find(n=>n>(rec.step||0)&&same(Buffer.from(code),Buffer.from(authenticator(Buffer.from(stored.seed,'hex'),n))));
  if(!match)return false;
  rec.step=match;await put(k,rec,rev);return true;
 }
 const joinKey=(id,o)=>'join/'+mac(account(id)+'/'+o.id);
 async function sendJoin(id,o){
  if(!deliver)throw new BadRequest('Email delivery is disabled. Request approval instead.');
  const k=joinKey(id,o),{rec,rev}=await load(k);
  if(rec.sent>clock()-minute||!await limit('join/'+account(id),5,15*minute))throw new BadRequest('Wait a minute before requesting another code.');
  const code=String(randomInt(10000000,100000000));
  await put(k,{sent:clock(),expires:clock()+10*minute,tries:0,value:mac(k+'/'+code)},rev);
  try{await deliver({to:[id.email],subject:'Confirm workspace membership',text:'Your membership code is '+code+'. It expires in 10 minutes. Use it only to join '+o.name+'. Do not share it.'})}
  catch{throw new BadRequest('Email delivery could not be confirmed. Request approval instead.')}
 }
 async function verifyJoin(id,o,code){
  const k=joinKey(id,o),{rec,rev}=await load(k);
  if(!rec.value||rec.expires<=clock()||rec.tries>=5)throw new BadRequest('Request a new membership code.');
  if(!same(Buffer.from(rec.value),Buffer.from(mac(k+'/'+String(code||'').trim())))){
   rec.tries++;await put(k,rec,rev);throw new BadRequest('Incorrect membership code.');
  }
  await put(k,{sent:rec.sent},rev);
 }
 const noticeEmail=ownerMail||env.OWNER_NOTIFICATION_EMAIL;
 async function notifyOwnership({to,name,event}){
  const recipients=[...new Set(to.filter(Boolean))];
  const results=await Promise.allSettled(recipients.map(email=>Promise.resolve().then(()=>{
   if(!deliver)throw Error('Mail unavailable');
   return deliver({to:[email],subject:'Staff Acknowledgments ownership update',
    text:event+' for '+name+'. Sign in to review the request or history in Security settings.\n'+origin+'/workspaces.html#security\nIf this was unexpected, contact your administrator.'});
  })));
  return {ok:true,notification:!to[0]||!to[1]||results.some(r=>r.status==='rejected')?'partial':'sent'};
 }
 return {identify,route,revoke,verifyStorage,hasEntra:!!entra,localKey,enrolled,confirm,sendJoin,verifyJoin,ownerMail:noticeEmail,notifyOwnership};
}
