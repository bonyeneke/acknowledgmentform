const $=id=>document.getElementById(id);
async function submit(finish){
 const form=$('register'),input=Object.fromEntries(new FormData(form));
 $('next').disabled=$('again').disabled=true;
 $('result').textContent='Please wait…';
 try{
  const res=await fetch('/auth/'+(finish?'reset':'code'),{method:'POST',headers:{'Content-Type':'application/json','X-Acknowledgment-Request':'1'},
   body:JSON.stringify({org:'@signup',email:input.email,...(finish?{name:input.name,password:input.password,code:input.code}:{purpose:'reset'})})});
  const result=await res.json();
  if(!res.ok)throw Error(res.status===401?'Check the code and email address. Existing users can sign in instead.':result.error);
  if(finish){
   form.reset();form.hidden=true;$('result').textContent=result.message;
   document.querySelector('nav a').textContent='Sign in and set up MFA';
  }else{
   $('finish').hidden=$('again').hidden=false;
   form.elements.code.required=form.elements.password.required=true;
   $('next').textContent='Create account';
   $('result').textContent='If eligible, check your email for a code valid for 10 minutes. Allow one minute before requesting another. If registration is restricted, ask for an invitation.';
   form.elements.code.focus();
  }
 }catch(e){$('result').textContent=e.message}
 finally{$('next').disabled=$('again').disabled=false}
}
$('register').onsubmit=e=>{e.preventDefault();submit(!$('finish').hidden)};
$('again').onclick=()=>submit(false);
