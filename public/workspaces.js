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
  if(res.status===428||res.status===401){location.replace('/signin.html'+(res.status===428?'?factor=1':''));return}
  const result=await res.json();
  if(!res.ok)throw Error(result.error);
  if(result.sent){$('message').textContent='Check your work email for an eight-digit membership code. It expires in 10 minutes.';return}
  await load();
  if(result.notification){
   $('message').textContent=result.notification==='sent'?'Ownership action recorded. Notifications accepted by the email gateway.':'Ownership action recorded. Some email notifications could not be confirmed.';
   return;
  }
  $('message').textContent=({domainStart:'TXT record ready. Open Company domains for the host and value.',domainVerify:'Domain verified for 90 days.',join:input.instant?'Membership activated.':'Request sent for administrator approval.'})[input.action]||'Saved successfully.';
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
  if(body.action==='recovery'){
   if(!confirm('I have reviewed the evidence and verified the authority to replace this owner. Request recovery?'))return;
   body.confirmed=true;
  }
  if(['accept','decline','cancel','transfer'].includes(body.action)&&!confirm('Confirm this ownership action?'))return;
  if(['domainRelease','domainRemove','domainRule','domainMode'].includes(body.action)&&!confirm('Apply this domain change to '+body.domain+'?'))return;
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
function domainPanel(box,w){
 const section=detail(box,'Company domains · '+w.domains.length);
 section.open=w.domains.some(c=>c.status==='pending');
 section.append(el('p','Optional. Verify an exact domain to help staff find this workspace. Public email providers cannot be claimed. Each subdomain needs its own record.'));
 form(section,'Generate TXT record',{action:'domainStart',org:w.id},field('Company domain','domain'));
 for(const c of w.domains){
  const base={org:w.id,domain:c.domain};
  const block=el('div','','dnsRecord');section.append(block);
  block.append(el('strong',c.domain),el('small',c.status.toUpperCase()+(c.expires?' · Expires '+new Date(c.expires).toLocaleString():'')));
  if(['pending','verified'].includes(c.status)){
   block.append(el('p','Add a TXT record at your DNS provider. If it adds the zone name automatically, enter only the relative host. Keep this record for rechecks.'));
   for(const [label,text] of [['Full TXT host',c.host],['TXT value',c.value]]){
    const row=line(block,label,'');row.append(el('code',text),button('Copy',async()=>{
     try{await navigator.clipboard.writeText(text);$('message').textContent=label+' copied.'}
     catch{$('message').textContent='Select the text and copy it manually.'}
    }));
   }
   block.append(button(c.status==='verified'?'Recheck and renew':'Verify domain',()=>change({...base,action:'domainVerify'})));
  }
  if(c.status==='expired')block.append(button('Generate new record',()=>change({...base,action:'domainStart'})));
  if(c.status==='verified'){
   block.append(el('p',c.instant?'Direct joining enabled. Matching users must verify their mailbox again.':'Joining requires administrator approval. Enabling direct joining allows matching verified mailboxes to join as staff.'));
   form(block,c.instant?'Require approval':'Enable direct joining',{...base,action:'domainMode',instant:!c.instant},field('Fresh authenticator code','code'));
  }
  const revoke=detail(block,'Remove domain');
  revoke.append(el('small','This stops discovery and direct joining. Existing memberships stay active.'));
  form(revoke,'Remove domain',{...base,action:'domainRemove'},field('Fresh authenticator code','code'));
 }
}
function providerPanel(c){
 if(!c.providers)return;
 const box=detail(content,'Email provider rules');
 box.append(el('p','Public providers can register but cannot claim domains. Disposable providers cannot register new accounts. Changes apply to subdomains too. Blocking a verified domain invalidates its verification.'));
 for(const [title,values] of [['Built-in public providers',c.providers.shared],['Built-in disposable providers',c.providers.temporary]]){
  detail(box,title).append(el('p',values.join(', ')));
 }
 for(const r of c.providers.rules)line(box,r.domain,r.kind);
 form(box,'Apply rule',{action:'domainRule'},field('Domain','domain'),field('Classification','kind',[['public','Public'],['disposable','Disposable'],['reset','Remove custom rule']]),field('Fresh authenticator code','code'));
}
function offer(s){
 const box=panel(content,'Verified workspace · '+s.name);
 box.append(el('p','Your work email matches '+s.domain+'. Request membership or create a separate organization below.'));
 const fields=()=>data.platform?[field('Your full name','name')]:[];
 form(box,'Request approval',{action:'join',org:s.id},...fields());
 if(s.instant){
  const d=detail(box,'Join directly as staff');
  d.append(el('p','Confirm access to your work mailbox with a new code. This code is only for this workspace.'));
  d.append(button('Send membership code',()=>change({action:'domainSend',org:s.id})));
  const code=field('Eight-digit membership code','code');
  code.lastElementChild.pattern='[0-9]{8}';
  form(d,'Verify and join',{action:'join',org:s.id,instant:true},...fields(),code);
 }
}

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
 for(const r of c.queue){
  const row=line(pending,r.label,r.name+' · '+r.email);
  if(r.similar?.length)row.append(el('strong','Similar names: '+r.similar.join(', '),'reviewFlag'));
  if(r.verifiedFirm)row.append(el('strong','Email domain verified by '+r.verifiedFirm,'reviewFlag'));
  decision(row,r);
 }
 providerPanel(c);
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
  for(const claim of o.domains||[]){
   const item=detail(box,claim.domain+' · '+claim.status);
   item.append(el('small','Release a disputed domain after review. A new owner must verify DNS before claiming it.'));
   form(item,'Release domain',{action:'domainRelease',org:o.id,domain:claim.domain},field('Fresh authenticator code','code'));
  }
  form(box,'Save subscription',{action:'plan',org:o.id},
   field('Plan','plan',['Trial','Starter','Business','Enterprise'].map(x=>[x,x]),o.plan.name==='Legacy'?'Business':o.plan.name),
   field('Seats','limit','number',o.plan.limit||Math.max(1,o.used)),field('Through (UTC)','end','date',expiry(o.plan),false));
 }
 historyList(content,c.events);
}
function personal(){
 content.append(el('h1','My workspaces'),el('p',data.name||'Choose a workspace to continue.'));
 if(data.suggestion)offer(data.suggestion);
 if(!data.workspaces.length&&!data.suggestion)content.append(el('p','You have no active memberships. Create an organization or enter a code from an administrator.'));
 for(const w of data.workspaces){
  const box=panel(content,w.name);
  const row=line(box,w.role,w.admin?usage(w):'');row.append(link('Open workspace','/?workspace='+encodeURIComponent(w.id)));
  if(w.owner&&w.domains)domainPanel(box,w);
  if(w.admin){
   const admin=detail(box,'Membership requests · '+w.requests.length);admin.open=!!w.requests.length;
   admin.append(el('p','Organization code'),el('code',w.id));
   for(const r of w.requests)decision(line(admin,r.name,r.email),r,w.id);
   if(data.security)box.append(link(w.owner?'Security and ownership':'Review ownership requests','#security'));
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
function securityPanel(){
 const s=data.security;
 content.append(el('h1','Security settings'));
 const me=panel(content,'My sign-in security');
 line(me,s.verified?'Authenticator verified for this session':'No authenticator check this session',
  s.reasons.length?'Required by '+s.reasons.join(' · '):'No mandatory policy for this account.');
 line(me,s.personal?'Personal MFA enabled':'Personal MFA optional','This preference follows your account across workspaces. Turning it off never overrides a mandatory policy.').append(
  link(s.personal?'Turn off personal MFA':'Enable personal MFA','/signin.html?factor=1&personal='+(s.personal?'off':'on')));
 me.append(el('small','The same MFA rules apply to all sign-in methods. The strictest policy across your memberships applies at sign-in.'));
 for(const w of s.workspaces){
  const box=panel(content,w.name);
  line(box,'Organization Owner',w.current);
  if(w.canManage)policyPanel(box,w);
  ownership(box,w,false);
 }
 if(data.platform){
  const recovery=panel(content,'Platform Owner · Organization recovery');
  recovery.append(el('p','For a documented loss of access. The replacement must be an existing enabled administrator with an authenticator. No workspace access is granted to the platform operator.'));
  if(!s.recoveries.length)recovery.append(el('small','No independently owned organizations are available for recovery.'));
  for(const w of s.recoveries){
   const d=detail(recovery,w.name+' · '+w.current);
   ownership(d,w,true);
  }
 }
}
function policyPanel(box,w){
 const p=w.policy;
 const d=detail(box,'MFA policy · '+({privileged:'Privileged users',all:'Everyone',selected:'Selected roles and people'})[p.mode]);
 d.append(el('p','Owners, administrators, everyone with elevated permissions and delegated auditors always require MFA. Choose which additional staff must use MFA, including those who sign in with passwords.'));
 const f=el('form','','securityForm');
 const mode=field('Require MFA for','mode',[['privileged','Privileged users only'],['all','Everyone'],['selected','Mandatory accounts plus selected roles or people']],p.mode);
 const selected=el('div','','selectionGrid');
 for(const [title,key,options] of [['Roles','roles',Object.entries(w.roles)],['Staff','people',w.people.map(x=>[x.id,x.name+' · '+(x.email||x.id)])]]){
  const block=el('fieldset');block.append(el('legend',title));
  for(const [value,label] of options){
   const item=el('label'),check=el('input');check.type='checkbox';check.value=value;check.name=key;check.checked=p[key].includes(value);
   item.append(check,el('span',label));block.append(item);
  }
  selected.append(block);
 }
 const select=mode.lastElementChild;
 select.onchange=()=>{selected.hidden=select.value!=='selected'};select.onchange();
 f.append(mode,selected,field('Fresh authenticator code','code'),el('button','Save MFA policy','primary'));
 f.onsubmit=e=>{
  e.preventDefault();const fields=new FormData(f);
  change({action:'policy',org:w.id,mode:select.value,roles:fields.getAll('roles'),people:fields.getAll('people'),code:fields.get('code')});
 };
 d.append(f);
}
function ownership(box,w,recovery){
 const pending=w.pending;
 if(pending){
  const section=panel(box,pending.type==='recovery'?'Ownership recovery pending':'Transfer awaiting acceptance');
  section.append(el('p','Proposed owner · '+pending.to+' · Expires '+new Date(pending.expires).toLocaleString()));
  if(pending.canRespond&&!recovery){
   section.append(el('p',pending.type==='recovery'?'Accepting makes you Organization Owner and disables the previous owner’s workspace access.':'Accepting makes you Organization Owner. The former owner remains an administrator unless transferring and leaving.'));
   for(const action of ['accept','decline'])form(section,action==='accept'?'Accept ownership':'Decline request',{action,org:w.id,key:pending.key},field('Fresh authenticator code','code'));
  }
  if(pending.canCancel)form(section,'Cancel request',{action:'cancel',org:w.id,key:pending.key},field('Fresh authenticator code','code'));
 }else if(recovery||w.canManage){
  const section=detail(box,recovery?'Start ownership recovery':'Transfer ownership');
  section.append(el('p',recovery?'Verify the firm’s authority first. Record a case reference, never confidential documents. On acceptance the former owner loses workspace access.':'The selected administrator has seven days to accept. Until then, you keep ownership.'));
  if(!w.candidates.length)section.append(el('small','An eligible second administrator is required.'));
  else{
   const target=field('Proposed Organization Owner','target',[['','Select an administrator'],...w.candidates.map(x=>[x.id,x.label])]);
   form(section,recovery?'Request recovery':'Request transfer',{action:recovery?'recovery':'transfer',org:w.id},target,
    ...(recovery?[field('Reason (10–500 characters)','reason'),field('Evidence or case reference','evidence')]:[]),field('Fresh authenticator code','code'));
  }
 }
 const d=detail(box,'Ownership history · '+w.history.length);
 if(!w.history.length)d.append(el('small','No ownership requests recorded yet.'));
 for(const h of w.history){
  line(d,h.from+' → '+h.to,[h.type,h.action,new Date(h.at).toLocaleString(),h.actor,h.reason,h.evidence].filter(Boolean).join(' · '));
 }
}

function render(){
 content.replaceChildren();$('tabs').replaceChildren();
 const security=data.security&&location.hash==='#security';
 const platform=data.platform&&location.hash!=='#personal'&&!security;
 for(const [text,url,selected] of [['My workspaces','#personal',!platform&&!security],...(data.security?[['Security settings','#security',security]]:[]),...(data.platform?[['Platform Admin','#platform',platform]]:[])]){
  const a=link(text,url);if(selected)a.setAttribute('aria-current','page');$('tabs').append(a);
 }
 if(security)securityPanel();else if(platform)consoleView();else personal();
}
window.onhashchange=()=>{if(data)render()};
load().catch(e=>{$('message').textContent=e.message;content.append(link('Sign in','/signin.html'))});
