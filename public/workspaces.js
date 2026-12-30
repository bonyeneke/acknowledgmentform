const $=id=>document.getElementById(id);
const content=$('content');
function el(tag,text='',cls=''){
 const n=document.createElement(tag);n.textContent=text;n.className=cls;return n;
}
function link(text,url){
 const a=el('a',text,'open');a.href=url;return a;
}
function panel(parent,title){
 const box=el('article');box.append(el('h2',title));parent.append(box);return box;
}
function detail(parent,title){
 const d=el('details');d.append(el('summary',title));parent.append(d);return d;
}
function line(parent,title,subtitle){
 const row=el('div','','line'),info=el('span',title);
 if(subtitle)info.append(el('small',subtitle));
 row.append(info);parent.append(row);return row;
}
function button(label,action){
 const b=el('button',label);b.type='button';b.onclick=action;return b;
}
function field(label,name,type='text',value='',required=true){
 const l=el('label',label),n=el(Array.isArray(type)?'select':'input');
 if(Array.isArray(type))for(const [key,text] of type)n.add(new Option(text,key));
 else n.type=type;
 n.name=name;n.required=required;if(value!=='')n.value=value;
 if(type==='number'){n.min=1;n.max=1000000}
 if(name==='code'){n.inputMode='numeric';n.autocomplete='off';n.pattern='[0-9]{6}'}
 l.append(n);return l;
}
let data,busy=false;
async function load(){
 const res=await fetch('/api/workspaces',{cache:'no-store'});
 if(res.status===428||res.status===401){location.replace('/signin.html'+(res.status===428?'?factor=1':''));return}
 data=await res.json();if(!res.ok)throw Error(data.error);
 render();
}
async function change(input){
 if(busy)return;
 busy=true;$('message').textContent='Saving…';
 try{
  const res=await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json','X-Acknowledgment-Request':'1'},body:JSON.stringify({...input,revision:data.revision})});
  const result=await res.json();
  if(!res.ok)throw Error(result.error);
  await load();$('message').textContent='Saved successfully.';
 }catch(e){$('message').textContent=e.message}
 finally{busy=false}
}
function form(parent,label,input,...fields){
 const f=el('form');f.append(...fields,el('button',label,'primary'));
 f.onsubmit=e=>{
  e.preventDefault();
  const body={...input,...Object.fromEntries(new FormData(f))};
  if(body.limit)body.limit=Number(body.limit);
  if(body.days)body.days=Number(body.days);
  if(body.action==='transfer'&&!confirm('Transfer ownership? You will remain an administrator.'))return;
  change(body);
 };
 parent.append(f);
}
function decision(row,r,org){
 for(const action of ['approve','reject'])row.append(button(action==='approve'?'Approve':'Reject',()=>{
  if(confirm((action==='approve'?'Approve':'Reject')+' this request for '+r.email+'?'))change({action,key:r.key,org});
 }));
}
function historyList(parent,events){
 const box=detail(parent,'Audit activity · '+events.length);
 for(const event of events)line(box,event.action,[new Date(event.at).toLocaleString(),event.org,event.actor].filter(Boolean).join(' · '));
}
const expiry=p=>p.end?new Date(p.end-1).toISOString().slice(0,10):'';
const usage=o=>o.plan.name+' · '+o.used+' / '+(o.plan.limit||'unlimited')+' seats'+(o.plan.end?(o.plan.end<Date.now()?' · Expired ':' · Through ')+expiry(o.plan):'');
function consoleView(){
 const c=data.console;
 content.append(el('h1','Platform Admin Console'),el('p','Manage registrations, workspace availability and licences.'));
 const grid=el('div','','grid');content.append(grid);
 const sum=k=>c.directory.reduce((n,o)=>n+o[k],0);
 for(const [label,value] of [['Organizations',c.directory.length],['Active organizations',c.directory.filter(o=>o.status==='active').length],['User identities',c.users],['Staff memberships',sum('count')],['Independent accounts',c.accounts],['Pending requests',c.pending],['Acknowledgment items',sum('items')],['Completed agreements',sum('completed')]]){
  const stat=el('article');stat.append(el('strong',String(value),'metric'),el('small',label));grid.append(stat);
 }
 const pending=panel(content,'Organization requests · '+c.queue.length);
 if(!c.queue.length)pending.append(el('small','No organization requests awaiting review.'));
 for(const r of c.queue)decision(line(pending,r.label,r.name+' · '+r.email),r);
 const config=detail(content,'Registration settings');
 form(config,'Save policy',{action:'registration'},field('Registration','mode',[['approval','Verify email, review new organizations'],['open','Verify email and allow immediate creation'],['invite','Invitation only, review new organizations']],c.registration));
 form(config,'Authorize email',{action:'invite'},field('Allow registration for','email','email'));
 config.append(el('small','Share the registration page with authorised applicants. Existing accounts keep their access.'));
 for(const email of c.invites)line(config,email,'Registration authorised').append(button('Revoke',()=>change({action:'revoke',email})));
 const trial=detail(content,'Defaults for new trials');
 form(trial,'Save defaults',{action:'trial'},field('Trial days','days','number',c.trial.days),field('Seats','limit','number',c.trial.seats));
 const list=panel(content,'Organizations and licences');
 list.append(link('Manage organizations','/?manage=1'));
 list.append(el('p','Limits apply to active staff seats. Expiry blocks growth while keeping records accessible. Plans are managed manually.'));
 for(const o of c.directory){
  const box=detail(list,o.name+' · '+o.status+' · '+usage(o));
  box.append(el('small',o.id+' · '+o.items+' items · '+o.completed+' completed agreements'));
  form(box,'Save subscription',{action:'plan',org:o.id},
   field('Plan','plan',['Trial','Starter','Business','Enterprise'].map(x=>[x,x]),o.plan.name==='Legacy'?'Business':o.plan.name),
   field('Seats','limit','number',o.plan.limit||Math.max(1,o.used)),field('Through (UTC)','end','date',expiry(o.plan),false));
 }
 historyList(content,c.events);
}
function personal(){
 content.append(el('h1','My workspaces'),el('p',data.name||'Choose a workspace to continue.'));
 if(!data.workspaces.length)content.append(el('p','You have no active memberships. Create an organization or enter a code from an administrator.'));
 for(const w of data.workspaces){
  const box=panel(content,w.name);
  const row=line(box,w.role,w.admin?usage(w):'');row.append(link('Open workspace','/?workspace='+encodeURIComponent(w.id)));
  if(w.admin){
   const admin=detail(box,'Membership requests · '+w.requests.length);admin.open=!!w.requests.length;
   admin.append(el('p','Organization code'),el('code',w.id));
   for(const r of w.requests)decision(line(admin,r.name,r.email),r,w.id);
   if(w.owner&&w.linked){
    const transfer=detail(box,'Transfer ownership');
    if(!w.candidates.length)transfer.append(el('p','Assign another verified administrator and ask them to enrol MFA first.'));
    else form(transfer,'Transfer ownership',{action:'transfer',org:w.id},field('New owner','target',w.candidates.map(p=>[p.id,p.name+' · '+p.email])),field('Fresh authenticator code','code'));
   }
   historyList(box,w.events);
  }
  if(w.linked&&!w.owner)box.append(button('Leave organization',()=>{if(confirm('Leave '+w.name+' and lose access?'))change({action:'leave',org:w.id})}));
 }
 if(data.personal){
  const grid=el('div','','grid');content.append(grid);
  for(const [action,title,label,key] of [['create','Create an organization','Organization name','label'],['join','Join an organization','Organization code','org']]){
   const box=panel(grid,title);
   box.append(el('small',action==='create'?'You become the owner once approved.':'An administrator must approve your request.'));
   form(box,action==='create'?'Submit organization':'Request membership',{action},...(data.platform?[field('Your full name','name')]:[]),field(label,key));
  }
  const history=panel(content,'My requests');
  if(!data.requests.length)history.append(el('small','No requests yet.'));
  for(const r of data.requests.slice().reverse()){
   const row=line(history,r.label,r.type+' · '+r.status+' · '+new Date(r.created).toLocaleDateString());
   if(r.status==='pending')row.append(button('Withdraw',()=>change({action:'withdraw',key:r.key})));
  }
 }
}
function render(){
 content.replaceChildren();$('tabs').replaceChildren();
 const platform=data.platform&&location.hash!=='#personal';
 for(const [text,url,selected] of [['My workspaces','#personal',!platform],...(data.platform?[['Platform Admin','#platform',platform]]:[])]){
  const a=link(text,url);if(selected)a.setAttribute('aria-current','page');$('tabs').append(a);
 }
 if(platform)consoleView();else personal();
}
window.onhashchange=()=>{if(data)render()};
load().catch(e=>{$('message').textContent=e.message;content.append(link('Sign in','/signin.html'))});
