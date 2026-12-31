import test from 'node:test';
import assert from 'node:assert/strict';

test('Platform and personal views stay separate and a member can open a workspace',async()=>{
 class Element {
  children=[];
  get lastElementChild(){return this.children.at(-1)}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  setAttribute(){}
  add(n){this.append(n)}
  flatten(){return [this,...this.children.flatMap(c=>c.flatten())]}
 }
 const nodes={content:new Element(),message:new Element(),tabs:new Element()};
 global.document={getElementById:id=>nodes[id],createElement:()=>new Element()};
 global.Option=Element;global.window={};global.location={hash:''};
 const plan={name:'Trial',limit:10};
 const payload={platform:true,personal:true,requests:[],workspaces:[{id:'org',role:'admin',name:'Test Org',admin:true,requests:[],events:[],plan,used:1}],
 console:{invites:[],directory:[{name:'Test Org',id:'org',plan,used:1,items:1,completed:1,status:'active'}],events:[],trial:{days:14,seats:10},queue:[],users:1,accounts:1,pending:0}};
 payload.security={personal:false,reasons:[],recoveries:[],workspaces:[{name:"Test Org",canManage:true,policy:{mode:"all",roles:[],people:[]},roles:{staff:"Staff"},people:[],history:[],candidates:[]}]};
 global.fetch=async()=>({ok:true,json:async()=>payload});
 await import('../public/workspaces.js');
 await new Promise(resolve=>setImmediate(resolve));
 const find=text=>nodes.content.flatten().find(n=>n.textContent===text);
 assert.ok(!nodes.message.textContent,nodes.message.textContent);
 assert.ok(find('Platform Admin Console'));
 assert.ok(find('Save subscription'));
 assert.ok(!find('Open workspace'));
 location.hash='#personal';window.onhashchange();
 assert.equal(find('Open workspace').href,'/?workspace=org');
 assert.ok(find('Request membership'));
 assert.ok(!find('Save subscription'));
 location.hash="#security";window.onhashchange();
 assert.ok(find("Save MFA policy"));
 assert.ok(find("My sign-in security"));
});
