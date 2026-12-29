import QR from './qr.js';
const $=id=>document.getElementById(id),params=new URLSearchParams(location.search);
let ticket;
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
 try{await fn()}catch(e){$('result').textContent=e.message}
 finally{controls.forEach(b=>b.disabled=false)}
}
function mode(){
 const m=$('mode').value;
 $('mail').hidden=m==='password';$('code').required=m!=='password';
 $('pwd').hidden=m==='otp';$('password').disabled=m==='otp';$('password').required=m!=='otp';
 $('password').autocomplete=m==='reset'?'new-password':'current-password';
 $('password').value=$('code').value='';
 $('hint').hidden=m!=='reset';$('forgot').hidden=m!=='password';
 $('submit').textContent=m==='reset'?'Save password':'Sign in';
 $('result').textContent='';
}
const credentials=()=>({org:$('org').value.trim(),email:$('email').value.trim()});
$('mode').onchange=mode;
$('forgot').onclick=()=>{$('mode').value='reset';mode()};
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
 e.preventDefault();run(async()=>{await post('factor',{ticket,code:$('totp').value});location.replace('/')});
};
if(params.has('factor')){
 $('primary').hidden=true;$('factor').hidden=$('exit').hidden=false;
 $('title').textContent='Verify your sign-in';$('intro').textContent='Privileged access requires your authenticator app.';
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
 const owner=params.has('owner')||params.get('org')==='@owner';
 const manual=params.has('manual')&&!owner;
 const invited=params.get('org')&&!owner&&!manual;
 $('org').value=owner?'@owner':invited?params.get('org'):'';
 $('manual').hidden=!manual;$('org').required=manual;
 $('links').hidden=owner||manual||!!invited;
 $('owner').hidden=!options.localOwner;
 $('back').hidden=!$('links').hidden;
 $('microsoft').hidden=!options.entra||owner||!!invited;
 if(params.has('verify'))$('microsoft').href='/auth/login?verify=1';
 if(owner||manual||invited){
  $('title').textContent=owner?'Platform owner sign-in':invited?'Sign in to your organisation':'Use organisation code';
  $('intro').textContent=owner?'Use your configured owner email.':invited?'Enter the email from your invitation.':'Enter your work email and the code from your invitation.';
 }
 function step(id,title){
  for(const name of ['start','verifyEmail','choices','login'])$(name).hidden=name!==id;
  $('links').hidden=$('microsoft').hidden=true;$('back').hidden=false;
  $('title').textContent=title;$('intro').textContent=credentials().email;
  $('result').textContent='';
 }
 async function proceed(row){
  if(row.org)$('org').value=row.org;
  if(row.provider==='entra'){
   location.assign('/auth/login?tenant='+encodeURIComponent(row.tenant)+(params.has('verify')?'&verify=1':''));
   return;
  }
  step('login',owner?'Platform owner sign-in':'Sign in');
  $('mode').value=row.provider==='otp'?'otp':'password';
  $('mode').parentElement.hidden=!manual;
  mode();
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
    if(owner||manual||invited)await proceed({provider:invited?params.get('method'):'password'});
    else await discover();
   }finally{if(!$('start').hidden)$('email').readOnly=false}
  });
 };
 $('verifyEmail').onsubmit=e=>{e.preventDefault();run(()=>discover($('selection').value))};
 $('resend').onclick=()=>run(()=>discover());
}
