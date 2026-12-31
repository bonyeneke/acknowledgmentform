import QR from './qr.js';
const $=id=>document.getElementById(id),params=new URLSearchParams(location.search);
let ticket;
const emailTicket=new URLSearchParams(location.hash.slice(1)).get('ticket');
if(emailTicket)history.replaceState(null,'',location.pathname+location.search);
async function post(action,input){
 const res=await fetch('/auth/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Acknowledgment-Request':'1'},body:JSON.stringify(input)});
 const r=await res.json();
 if(!res.ok)throw Error(r.error||'Try again.');
 return r;
}
async function run(fn){
 $('result').textContent='Please wait…';
 const controls=Array.from(document.querySelectorAll('button'));
 controls.forEach(b=>b.disabled=true);
 try{await fn()}catch(e){
  $('result').textContent=e.message;
  if(!params.has('manual')&&!params.has('factor')){
   $('fallback').textContent='Sign in using organisation code';
   $('links').hidden=false;
  }
 }
 finally{controls.forEach(b=>b.disabled=false)}
}
function mode(){
 const m=$('mode').value;
 $('send').textContent='Send email code';
 $('mail').hidden=m==='password';$('code').required=m!=='password';
 $('pwd').hidden=m==='otp';$('password').disabled=m==='otp';$('password').required=m!=='otp';
 $('password').pattern=m==='reset'?String.raw`(?=.*\p{L})(?=.*\p{Nd}).{8,256}` : '.*';
 $('password').title=m==='reset'?'Use at least 8 characters including a letter and a number.':'';
 $('password').autocomplete=m==='reset'?'new-password':'current-password';
 $('password').value=$('code').value='';
 $('hint').hidden=m!=='reset';$('forgot').hidden=m!=='password';
 $('submit').textContent=m==='reset'?'Save password':'Sign in';
 $('result').textContent='';
}
const credentials=()=>({org:$('org').value.trim(),email:$('email').value.trim()});
$('mode').onchange=mode;
$('forgot').onclick=()=>{
 $('mode').value='reset';mode();
 $('send').textContent='Resend reset code';
 $('send').click();
};
$('send').onclick=()=>run(async()=>{
 if(!$('email').reportValidity()){$('result').textContent='Enter your work email.';return}
 $('result').textContent=(await post('code',{...credentials(),purpose:$('mode').value})).message;
 $('code').focus();
});
$('login').onsubmit=e=>{
 e.preventDefault();run(async()=>{
  const m=$('mode').value;
  const r=await post(m,{...credentials(),password:$('password').value,code:$('code').value,verify:params.has('verify')});
  if(m==='reset'){$('mode').value='password';mode();$('result').textContent=r.message;return}
  location.replace('/');
 });
};
$('factor').onsubmit=e=>{
 e.preventDefault();run(async()=>{const personal=params.get('personal');
  const r=await post('factor',{ticket,code:$('totp').value,...(personal==='on'||personal==='off'?{personal:personal==='on'}:{})});
  if(r.reenrol){location.reload();return}
  location.replace(personal?'/workspaces.html#security':'/')});
};
if(params.has('factor')){
  $("registration").hidden=true;
 $('primary').hidden=true;$('factor').hidden=$('exit').hidden=false;
 $('title').textContent=params.get('personal')==='off'?'Turn off personal MFA':params.get('personal')==='on'?'Enable personal MFA':'Verify your sign-in';$('intro').textContent='Use your authenticator app to complete sign-in.';
 await run(async()=>{
  const r=await post('enrol',{});$('result').textContent='';
  if(r.enrolled)return;
  ticket=r.ticket;$('setup').hidden=false;$('secret').textContent=r.secret;$('backup').textContent=r.backup;
  const q=new QR(0,1);
  q.addData('otpauth://totp/StaffAck:'+r.label+'?secret='+r.secret+'&issuer=StaffAck');q.make();
  const c=$('qr'),n=q.getModuleCount();c.width=c.height=(n+8)*5;
  const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='black';
  for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(q.isDark(i,j))ctx.fillRect((j+4)*5,(i+4)*5,5,5);
 });
}else{
 const options=await (await fetch('/auth/options')).json();
 const manual=params.has('manual');
 const invited=params.get('org')&&!manual;
  $("registration").hidden=!!invited||manual||!!emailTicket;
 $('org').value=invited?params.get('org'):'';
 $('manual').hidden=!manual;$('org').required=manual;
 $('back').hidden=!manual&&!invited;
 if(params.has('verify'))$('fallback').href='?manual=1&verify=1';
 $('microsoft').hidden=!options.entra||!!invited;
 if(params.has('verify'))$('microsoft').href='/auth/login?verify=1';
 if(manual||invited){
  $('title').textContent=invited?'Sign in to your organisation':'Use organisation code';
  $('intro').textContent=invited?'Enter the email from your invitation.':'Enter your work email and the code from your invitation.';
 }
 const firstTitle=$('title').textContent,firstIntro=$('intro').textContent;
 function restoreStart(){
  $("registration").hidden=!!invited||manual;
  for(const id of ['login','verifyEmail','choices','links'])$(id).hidden=true;
  $('choices').replaceChildren();
  $('start').hidden=false;$('email').readOnly=false;
  $('org').value=invited?params.get('org'):'';
  for(const id of ['password','code','selection'])$(id).value='';
  $('microsoft').hidden=!options.entra||!!invited;
  $('title').textContent=firstTitle;$('intro').textContent=firstIntro;
  $('back').hidden=!manual&&!invited;
  $('result').textContent='';$('email').focus();
 }
 window.addEventListener('popstate',()=>{if(!history.state?.signInStep)restoreStart()});
 $('back').onclick=e=>{
  if(!$('start').hidden)return;
  e.preventDefault();
  if(history.state?.signInStep)history.back();else restoreStart();
 };
 function step(id,title){
  $("registration").hidden=true;
  if(!$('start').hidden&&!history.state?.signInStep)history.pushState({signInStep:true},'');

  for(const name of ['start','verifyEmail','choices','login'])$(name).hidden=name!==id;
  $('links').hidden=manual;
  $('fallback').textContent='Use another organisation';
  $('microsoft').hidden=true;$('back').hidden=false;
  $('title').textContent=title;$('intro').textContent=credentials().email;
  $('result').textContent='';
 }
 const preference=$('preference');
 if(invited)preference.value=params.get('method')==='otp'?'otp':'password';
 preference.onchange=()=>{
  $('continue').textContent=({link:'Send sign-in link',otp:'Send code'})[preference.value]||'Continue';
 };
 preference.onchange();
 if(emailTicket){
  $('title').textContent='Confirm your email';
  $('intro').textContent='Enter the work email that received this sign-in link.';
  $('methodLabel').hidden=$('microsoft').hidden=true;
  $('continue').textContent='Sign in';
  $('back').hidden=false;
 }
 async function proceed(row){
  if(row.org)$('org').value=row.org;
  if(row.provider==='entra'){
   location.assign('/auth/login?tenant='+encodeURIComponent(row.tenant)+(params.has('verify')?'&verify=1':''));
   return;
  }
  const wanted=preference.value;
  if(wanted==='link'&&row.provider==='otp'){
   const result=await post('code',{...credentials(),purpose:'otp',delivery:'link'});
   step('sent','Check your inbox');
   $('result').textContent=result.message;
   return;
  }
  step('login','Sign in');
  $('mode').value=row.provider==='otp'?'otp':'password';
  $('mode').parentElement.hidden=!manual;
  mode();
  if(wanted!=='auto'&&(wanted==='password')!==(row.provider==='password')){
   $('result').textContent=row.provider==='password'
    ? 'Enter your password. For first access or a forgotten password, select Set or reset password to request a code.'
    : 'Select Send email code to continue with a one-time code.';
   return;
  }
  if(row.provider==='otp'){
   $('result').textContent=(await post('code',{...credentials(),purpose:'otp'})).message;
   $('send').textContent='Resend email code';$('code').focus();
  }else $('password').focus();
 }
 async function discover(code){
  const r=await post('discover',{email:credentials().email,code});
  if(r.verify){
   step('verifyEmail','Verify your email');
   $('result').textContent='Check your inbox for an eight-digit code. Allow a minute before requesting another.';
   $('selection').focus();return;
  }
  if(!r.choices)return proceed(r);
  step('choices','Choose your organisation');
  for(const row of r.choices){
   const button=document.createElement('button');button.textContent=row.name;
   button.onclick=()=>run(()=>proceed(row));$('choices').append(button);
  }
 }
 $('start').onsubmit=e=>{
  e.preventDefault();
  $('email').readOnly=true;
  run(async()=>{
   try{
    if(emailTicket){
     await post('otp',{email:credentials().email,ticket:emailTicket});
     location.replace('/');return;
    }
    if(manual||invited)await proceed({provider:invited?params.get('method'):['otp','link'].includes(preference.value)?'otp':'password'});
    else await discover();
   }finally{if(!$('start').hidden)$('email').readOnly=false}
  });
 };
 $('verifyEmail').onsubmit=e=>{e.preventDefault();run(()=>discover($('selection').value))};
 $('resend').onclick=()=>run(()=>discover());
}
