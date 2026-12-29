import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Owner password setup sends one request and both Back controls preserve only email and preference',async()=>{
 const nodes={},requests=[];
 const html=readFileSync(new URL('../public/signin.html',import.meta.url),'utf8');
 for(const [,tag,id] of html.matchAll(/(<[^>]+id="([^"]+)"[^>]*>)/g)){
  nodes[id]={value:'',hidden:tag.includes('hidden'),parentElement:{},focus(){},reportValidity(){return true},replaceChildren(){},click(){this.onclick()}};
 }
 let back;
 global.document={getElementById:id=>nodes[id],querySelectorAll:()=>[]};
 global.location={hash:'',search:''};
 global.window={addEventListener:(name,fn)=>{back=fn}};
 global.history={pushState(s){this.state=s},back(){this.state=null;back()}};
 global.fetch=async(url,opts)=>{
  if(opts)requests.push([url,JSON.parse(opts.body)]);
  return {ok:true,json:async()=>({provider:'password',message:'Check your inbox'})};
 };
 await import('../public/signin.js');
 const email='test@example.org',tick=()=>new Promise(r=>setImmediate(r));
 nodes.email.value=email;nodes.preference.value='link';
 const event={preventDefault(){}};
 nodes.start.onsubmit(event);await tick();
 assert.match(nodes.result.textContent,/first access/);
 nodes.forgot.click();await tick();
 assert.deepEqual(requests.at(-1),['/auth/code',{org:'',email,purpose:'reset'}]);
 assert.equal(requests.length,2);
 nodes.password.value='sensitive';nodes.code.value='12345678';
 nodes.back.onclick(event);
 assert.equal(nodes.email.value,email);assert.equal(nodes.email.readOnly,false);
 assert.equal(nodes.password.value+nodes.code.value,'');
 nodes.start.onsubmit(event);await tick();
 history.back();assert.equal(nodes.start.hidden,false);assert.equal(nodes.email.value,email);
});
