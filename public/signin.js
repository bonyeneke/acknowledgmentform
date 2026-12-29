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
 if(!$('org').reportValidity()||!$('email').reportValidity()){$('result').textContent='Enter the organisation code and email.';return}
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
 $('org').value=params.get('org')||'';
 $('mode').value=params.get('method')==='otp'?'otp':'password';mode();
 if(params.has('verify')){$('title').textContent='Sign in again';$('intro').textContent='Use the same work account, then reopen your acknowledgement.'}
 const options=await (await fetch('/auth/options')).json();
 $('microsoft').hidden=!options.entra;
}
