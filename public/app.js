import {methods as loginNames,method as loginMethod,local as localAccount,policy as loginPolicy} from './methods.js';
import {accessRoles, assigned, ordinary, catalog, rights, permissions, landing, canVisit} from './roles.js';
import {isValidEmail, readStaffFile} from './staff-import.js';
import {isDirectoryId, readEntraMembers, reconcileEntraMembers} from './entra-reconciliation.js';
import {createMigrationBackup} from './migration-backup.js';

import {levels,matches,age,escalation,eligible} from './schedule.js';
import {outstanding} from './schedule.js';
const $ = (id) => document.getElementById(id);
const day = 86_400_000;
const sample = [
  ['Protect firm and client information', 'Keep client records in approved systems and share them only with colleagues who need access for their work.', 'Check recipients and permissions before sharing a file. If you send information to the wrong recipient, report the incident promptly.'],
  ['Secure your account and devices', 'Use multifactor authentication and lock your screen when you step away. Keep work devices current and use approved tools for remote access.', 'Report unexpected sign-in prompts and suspicious messages through your IT support channel.'],
  ['Report security incidents', 'Notify IT promptly if a device is lost, an account may be compromised, or client information is disclosed in error. Include when it happened and what information may be affected.', 'This is the end of the sample policy. Confirm below when you have finished reading.']
];
async function api(path, {method = 'GET', body, contentType = 'application/json'} = {}) {
  const result = await fetch('/api' + path, {
    method, body, credentials: 'same-origin',
    headers: method === 'GET' ? {} : {'Content-Type': contentType, 'X-Acknowledgment-Request': '1'}
  });
  if (!result.ok) {
    const detail = await result.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error || 'The request could not be completed.'), {status: result.status});
  }
  return result;
}

let session;
try {
  session = await (await api('/session')).json();
} catch (error) {
  $('notice').textContent = error.message + ' ';
  if(error.status===401||error.status===428)location.replace('/signin.html'+(error.status===428?'?factor=1':''));
  if(error.status===403){const a=document.createElement('a');a.href='/signin.html';a.textContent='Use a different account';$('notice').append(a)}
  throw error;
}
const routeParams=new URLSearchParams(location.search);
if((session.owner||session.personal)&&!routeParams.has('workspace')&&!routeParams.has('manage')&&location.hash!=='#organizations'){
 location.replace('/workspaces.html');
 await new Promise(()=>{});
}
const organizations = session.organizations;
const availableOrganizations = () => organizations.filter((organization) => !organization.removed);
const emptyOrganization = {id: '', name: '', staff: [], docs: [], assignments: [], log: []};
let data = availableOrganizations().find(o=>o.id===routeParams.get('workspace'))||availableOrganizations()[0] || emptyOrganization;
const membership = (id = data.id) => session.memberships[id] || (session.owner ? {role:'owner',roles:['owner'],grants:Object.keys(permissions)} : {});
let currentStaff = membership().staffId || '';
let saveQueue = Promise.resolve();
let saveFailed = false;
let openDocument = '';
let staffPage = 0;
let reportStaffPage = 0;
let accessPage = 0;
let rosterPage = 0;
let editingOrganization;
let staffToEdit;
let entraMembers;
let entraPreviewGeneration = 0;
let selectedRecipientIds = new Set();
const pageSize = 25;
let active = null;
let readerGeneration = 0;
let reached = false;
let ready = false;
let readerFileUrl;
let versionSource;
let editingAgreement = false;
let responding = false;

const date = (value) => new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium'}).format(value);
const timestamp = (value) => new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeStyle: 'short'}).format(value);
const staff = (id) => data.staff.find((item) => item.id === id);
const doc = (id) => data.docs.find((item) => item.id === id);
// Earlier versions recorded one action in done. Its item type identifies that action.
const acknowledgmentTime = (item) => item.acknowledgedAt || (doc(item.doc).confirmation !== 'agree' ? item.done : undefined);
const agreementTime = (item) => item.declinedAt ? undefined : item.agreedAt || (doc(item.doc).confirmation === 'agree' ? item.done : undefined);
const decisionTime = (item) => item.declinedAt || agreementTime(item);
const response = (item) => doc(item.doc).level===1?"Receipt only": item.declinedAt ? 'Declined' : agreementTime(item) ? 'Agreed' : 'No response';
const resolved = (item) => Boolean(acknowledgmentTime(item) && (doc(item.doc).level===1||agreementTime(item)));
const status = (item, now = Date.now()) => item.declinedAt ? 'Declined' :
  resolved(item) ? 'Complete' : item.due < now ? 'Overdue' : 'Pending';
const tally = (assignments, now) => {
  const totals = {Acknowledged: 0, Agreed: 0, Declined: 0, Complete: 0, Pending: 0, Overdue: 0, Unanswered: 0};
  for (const item of assignments) {
    totals[status(item, now)] += 1;
    if (acknowledgmentTime(item)) totals.Acknowledged += 1;
    if (agreementTime(item)) totals.Agreed += 1;
    if (doc(item.doc).level!==1&&!decisionTime(item)) totals.Unanswered += 1;
  }
  return totals;
};
const activeDocuments = (organization = data) => organization.docs.filter((item) => !item.archived);
const family = (document) => document.series || document.id;
const contentType = (document) => document.kind === 'statement' ? 'Text statement' : document.kind === 'attachment' ? 'File attachment' : document.id === 'policy' ? 'Sample policy' : 'PDF';
const confirmationType = 'Acknowledgment and agreement';


const defaultNotificationSettings = {recipientIds: [], interval: 1, unit: 'days'};
const notificationSettings = (organization) => organization.notificationSettings || defaultNotificationSettings;
const eligibleRecipient = (person) => Boolean(person.email && isValidEmail(person.email));
const declineRecipients = (organization) => {
  const selected = new Set(notificationSettings(organization).recipientIds);
  return organization.staff.filter((person) => selected.has(person.id) && eligibleRecipient(person));
};
for (const organization of organizations) {
  const settings = organization.notificationSettings;
  if (!settings || !Array.isArray(settings.recipients)) continue;
  const previous = new Set(settings.recipients.map((email) => email.toLowerCase()));
  settings.recipientIds = organization.staff.filter((person) => eligibleRecipient(person) && previous.has(person.email.toLowerCase())).map((person) => person.id);
  delete settings.recipients;
}
const reminderInterval = (settings) => settings.interval * (settings.unit === 'hours' ? day / 24 : day);
const cadence = (settings) => 'every ' + settings.interval + ' ' + (settings.interval === 1 ? settings.unit.slice(0, -1) : settings.unit);

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function save(message, invite) {
  const changes = structuredClone(organizations.filter(item => item.id===data.id&&(!session.owner||membership().role==='admin'||grants().includes('publish')||grants().includes('directory'))||session.owner&&(!session.memberships[item.id]||session.memberships[item.id].role==='owner')));
  $('notice').textContent = 'Saving…';
  saveQueue = saveQueue.then(async () => {
    if (saveFailed) return;
    try {
      const result = await (await api('/admin/organizations', {method: 'PUT', body: JSON.stringify({revision: session.revision, organizations: changes,invite})})).json();
      session.revision = result.revision;
      if(session.owner) {
        const fresh=await (await api('/session')).json();
        session.memberships=fresh.memberships;session.directory=fresh.directory;
        currentStaff=membership().staffId||'';
        $('switchView').hidden=!currentStaff;
        render();
      }
      $('notice').textContent = message;
    } catch (error) {
      saveFailed = true;
      $('notice').textContent = 'Changes were not saved. ' + error.message + ' Reload before making more changes.';
    }
  });
  render();
}

$('switchView').onclick = () => view(document.body.classList.contains('admin-mode'));
function view(personalView = false) {
  const role = membership().role;
  const isAdmin = (grants().length>0||session.owner&&routeParams.has('manage')) && !personalView;
  $('switchView').hidden = !grants().length || !membership().staffId;
  $('switchView').textContent = isAdmin ? 'My acknowledgments' : 'Administration';
  document.body.classList.toggle('admin-mode', isAdmin);
  $(isAdmin ? 'adminToolbar' : 'staffToolbar').append($('organizationBar'));
  $('adminToolbar').hidden = !isAdmin;
  $('admin').hidden = !isAdmin;
  $('staff').hidden = isAdmin;
  $('heading').textContent = role === 'reports' ? 'Reports' : isAdmin ? 'Administration' : 'Your acknowledgments';
  const current = adminNavigation.find((button) => button.getAttribute('aria-current') === 'page')?.getAttribute('aria-controls');
  if (isAdmin && (!current || !canOpenSection(current))) showAdminSection(landing(grants()));
  render();
}

import {rosterAction,defaults,stage,next,accepted,queue,recordLogin} from './activation.js';
let ivGeneration=0,ivState,ivOrg,ivSelection=new Set();
const demoMode=false;
const ivDate=value=>value?timestamp(value):'—';
function ivEnabled(p){return loginPolicy(data).includes(loginMethod(p))&&!p.disabled&&p.active!==false&&(demoMode?p.entraVerified!==false:p.entraVerified===true)}
function demoBook(org){
 const book=org.activationDemo||={settings:{...defaults},rows:{}};
 for(const p of org.staff){
  const r=book.rows[p.id]||={},enabled=ivEnabled(p);
  if(book.settings.auto&&enabled&&!r.enabled&&!r.sent)queue(r,Date.now());
  if(!enabled)delete r.queued;
  r.enabled=enabled;
 }
 return book;
}
function simulateQueue(org){
 const b=demoBook(org),now=Date.now();
 b.times=(b.times||[]).filter(t=>now-t<60000);
 for(const p of org.staff){
  const r=b.rows[p.id],job=next(r,b.settings,now);
  if(!job||!r.enabled||p.pauseUntil>=new Date(now+3600000).toISOString().slice(0,10)||b.times.length>=b.settings.rate)continue;
  if(job==='manager'&&!r.manager&&now-r.sent>=604800000&&(!p.manager||!ivEnabled(org.staff.find(x=>x.id===p.manager)||{disabled:true})))r.manager=-1;
  const to=['manager','officer'].includes(job)?org.staff.find(x=>x.id===p[job]):p;
  if(!to||!ivEnabled(to)){r.blocked='Missing '+job;continue}
  delete r.blocked;r.attempted=now;
  accepted(r,job,now,b.settings.expiry);b.times.push(now);
  org.log.unshift({at:now,message:'Activation · '+job+' simulated for '+to.name+' · '+p.name});
 }
 return b;
}
async function activationRequest(org,input){
await saveQueue;
 if(saveFailed)throw Error('Reload before inviting staff.');
 return (await api('/organizations/'+org.id+'/activation',input?{method:'POST',body:JSON.stringify(input)}:{})).json();
}
function activationSummary(org,book){
 const groups={'Not activated':[],'Activated · outstanding':[],'Fully compliant':[],'Activated · no active items':[]};
 for(const p of org.staff.filter(ivEnabled)){
  const items=org.assignments.filter(a=>a.staff===p.id&&!doc(a.doc)?.archived);
  const label=!book.rows[p.id]?.first?'Not activated':!items.length?'Activated · no active items':items.every(resolved)?'Fully compliant':'Activated · outstanding';
  groups[label].push(p.name);
 }
 $('ivSummary').replaceChildren(...Object.entries(groups).map(([label,names])=>{
  const d=node('details');d.append(node('summary',label+' · '+names.length),node('p',names.join(', ')||'None'));return d;
 }));
}
async function loadActivation(reset=false,focus){
 const org=data,gen=++ivGeneration;
 const panel=!$('invites').hidden&&grants().includes('directory');
 const centre=!$('centre').hidden&&grants().includes('reports');
 const roster=!$('staffRoster').hidden&&grants().includes('directory');
 if(!org.id||!panel&&!centre&&!roster)return;
 if(reset||ivOrg!==org){
  ivState=null;
  ivSelection.clear();$('ivRows').replaceChildren();$('ivStats').replaceChildren();$('ivSummary').replaceChildren();
  $('ivGroup').selectedIndex=0;$('ivMessage').textContent='';
  $('ivDept').replaceChildren(new Option('All departments',''),...departments().map(x=>new Option(x,x)));
 }
 ivOrg=org;
 if(roster){ivState=null;renderRoster()}
 try{
  const book=await activationRequest(org);
  if(gen!==ivGeneration||org!==data)return;
  ivState=book;
  if(roster)renderRoster();
  if(centre)activationSummary(org,book);
  if(!panel)return;
  const s=book.settings;
  $('ivConfig').hidden=!fullAccess();
  $('ivAuto').checked=s.auto;$('ivEsc').checked=s.escalate;$('ivRemind').checked=s.remind;
  $('ivExpiry').value=s.expiry;$('ivRate').value=s.rate;
  $('ivInfo').textContent=(demoMode?'Demo · emails and sign-ins are simulated. ':'Sent means accepted by the mail gateway. ')+'A link open may come from a scanner. Only sign-in activates an account. Tracking starts with this release.';
  if(focus)ivSelection.add(focus);
  displayInvites();
  if(focus&&$('ivPreview').disabled===false)$('ivPreview').click();
  else if(focus){
    const r=book.rows[focus];
    $('ivMessage').textContent=(org.staff.find(p=>p.id===focus)?.name||'Staff member')+' · '+(r?.first?'Already activated':r?.queued?'Invitation already queued':'Check work email and sign-in access');
  }
 }catch(e){
  if(gen!==ivGeneration||org!==data)return;
  if(roster){ivState={rows:{},failed:true};renderRoster();$('notice').textContent='Could not refresh invitation status. '+e.message}$('ivMessage').textContent=e.message;$('ivSummary').textContent=e.message}
}
function displayInvites(){
 if(!ivState||data!==ivOrg)return;
 const all=data.staff.filter(p=>ivEnabled(p)&&Object.hasOwn(ivState.rows,p.id)&&(fullAccess()||ordinary(p)&&manageable(p)));
 const rec=p=>ivState.rows[p.id],now=Date.now();
 const selected=$('ivGroup').value,dept=$('ivDept').value;
 const people=all.filter(p=>{
  const r=rec(p);
  return matches(p,{department:dept})&&(selected==='All active staff'||(selected==='Never signed in'?!r.first:selected==='No recorded click'?r.sent&&!r.first&&!r.clicked:selected==='Link opened'?r.clicked&&!r.first:stage(r)===selected));
 });
 const can=p=>p.id!==membership().staffId&&!rec(p).self&&!rec(p).first&&!rec(p).queued&&(demoMode||rec(p).enabled);
 const eligible=people.filter(can);
 const activated=all.filter(p=>rec(p).first).length;
 $('ivStats').replaceChildren(...[['Active',all.length],['Invited',all.filter(p=>rec(p).sent).length],['No recorded click',all.filter(p=>rec(p).sent&&!rec(p).first&&!rec(p).clicked).length],['Opened · no login',all.filter(p=>rec(p).clicked&&!rec(p).first).length],['Activated',activated],['Failed',all.filter(p=>rec(p).failed).length],['Activation',all.length?Math.round(100*activated/all.length)+'%':'—']].map(([label,n])=>{
  const v=node('div',label);v.append(node('strong',String(n)));return v;
 }));
 const chosen=()=>eligible.filter(p=>ivSelection.has(p.id));
 function update(){
  $('ivCount').textContent=people.length+' shown · '+eligible.length+' eligible · '+chosen().length+' selected';
  $('ivPreview').disabled=!chosen().length;
  $('ivAll').disabled=!eligible.length;
  $('ivAll').textContent=chosen().length===eligible.length&&eligible.length?'Clear selection':'Select eligible';
 }
 $('ivAll').onclick=()=>{const clear=chosen().length===eligible.length;for(const p of eligible)clear?ivSelection.delete(p.id):ivSelection.add(p.id);displayInvites()};
 $('ivPreview').onclick=()=>{
  const list=chosen(),org=data;
  $('ivTitle').textContent='Invite '+list.length+' staff · '+org.name;
  $('ivList').replaceChildren(...list.map(p=>node('li',p.name+' · '+(p.email||'Demo account'))));
  $('ivSend').onclick=async()=>{
   if(org!==data)return;
   $('ivSend').disabled=true;
   try{
    const result=await activationRequest(org,{ids:list.map(p=>p.id)});
    ivSelection.clear();$('ivDialog').close();
    $('ivMessage').textContent=result.count+(demoMode?' simulated invitations queued.':' invitations queued. Refresh to check delivery attempts.');
    await loadActivation();
   }catch(e){$('ivDialog').close();$('ivMessage').textContent=e.message}
   finally{$('ivSend').disabled=false}
  };
  $('ivDialog').showModal();
 };
 $('ivRows').replaceChildren(...people.map(p=>{
  const r=rec(p),tr=node('tr'),box=node('input'),cell=node('td'),who=node('td',p.name),status=node('td',stage(r)),actions=node('td');
  box.type='checkbox';box.disabled=!can(p);box.checked=can(p)&&ivSelection.has(p.id);box.setAttribute('aria-label','Invite '+p.name);
  box.onchange=()=>{box.checked?ivSelection.add(p.id):ivSelection.delete(p.id);update()};cell.append(box);
  who.append(node('small',p.department||'No department'),node('small',p.email||'No email'),node('small',loginNames[loginMethod(p)]));
  if(!demoMode&&!r.enabled)status.append(node('small','Check email and sign-in access'));
  if(r.retryJob)status.append(node('small','Delivery failed · '+r.retryJob));
  if(r.blocked)status.append(node('small',r.blocked));
  if(r.retry>now&&!r.failed)status.append(node('small','Retry due '+ivDate(r.retry)));
  const history=node('td',r.sent?'First sent '+ivDate(r.sent):'No recorded send');
  for(const [k,label] of Object.entries({attempted:'Attempt',lastSent:'Latest send',clicked:'First open',lastClick:'Last open',expires:'Link expiry',manager:'Manager',officer:'Officer'}))if(r[k]>0)history.append(node('small',label+' · '+ivDate(r[k])));
  history.append(node('small',(r.reminders||0)+' reminders'));
  const login=node('td',ivDate(r.first));login.append(node('small',ivDate(r.last)));
  if(r.history?.length){
    const history=node('details');history.append(node('summary','Sign-in history'));
    for(const h of r.history)history.append(node('small',ivDate(h.at)+' · '+h.provider+(h.mfa?' · MFA':'')));
    login.append(history);
  }
  if(can(p)){const b=node('button',r.failed?'Retry':r.sent?'Resend':'Invite');b.onclick=()=>{ivSelection=new Set([p.id]);displayInvites();$('ivPreview').click()};actions.append(b)}
  if(demoMode){
   for(const action of ['Open link','Sign in']){
    if(action==='Open link'&&(!r.sent||r.first||r.expires<=now))continue;
    const b=node('button',action);b.onclick=()=>{
     if(action==='Sign in')recordLogin(r,Date.now());else{r.clicked||=Date.now();r.lastClick=Date.now()}
     save('Simulated '+action+' · '+p.name);
    };actions.append(b);
   }
  }
  tr.append(cell,who,status,history,login,actions);return tr;
 }));
 update();
}
$('ivCancel').onclick=()=>$('ivDialog').close();
$('ivRefresh').onclick=()=>loadActivation();
$('ivGroup').onchange=$('ivDept').onchange=()=>{ivSelection.clear();displayInvites()};
$('ivForm').onsubmit=async e=>{
 e.preventDefault();
 try{
  await activationRequest(data,{settings:{rate:+$('ivRate').value,expiry:+$('ivExpiry').value,auto:$('ivAuto').checked,remind:$('ivRemind').checked,escalate:$('ivEsc').checked}});
  $('ivMessage').textContent='Invitation settings saved.';await loadActivation();
 }catch(e){$('ivMessage').textContent=e.message}
};

import {select as selectEvidence,summary as evidenceSummary,build as buildEvidence,snapshot as profileAtAssignment} from './evidence.js';
import {hash as evidenceHash} from './formats.js';
let evEpoch=0,evData,evOrg,evExpiry;
const evFields=['evDept','evPerson','evDoc','evStart','evEnd','evStatus'];
function evFilter(){
 return {department:$('evDept').value,staff:$('evPerson').value,doc:$('evDoc').value,from:$('evStart').value,to:$('evEnd').value,status:$('evStatus').value,format:$('evFormat').value,originals:$('evOriginal').checked,certificates:$('evCert').checked,details:$('evPrivate').checked};
}
function evMatch(r,f){
 const date=r.assigned.slice(0,10);
 return (!f.department||f.department===r.department)&&(!f.staff||f.staff===r.staff)&&(!f.doc||f.doc===r.doc)&&(!f.status||f.status===r.status)&&(!f.from||date>=f.from)&&(!f.to||date&&date<=f.to);
}
function evOptions(id,items,caption){
 $(id).replaceChildren(new Option(caption,''),...Array.from(new Map(items),([v,label])=>new Option(label,v)));
}
function evDraw(){
 if(!evData)return;
 const f=evFilter(),rows=evData.rows.filter(r=>evMatch(r,f));
 $('evBuild').disabled=!rows.length;
 $('evOriginal').disabled=$('evCert').disabled=f.format!=='zip';
 $('evPrivate').disabled=!evData.details||!['zip','xlsx'].includes(f.format);
 $('evStats').replaceChildren(...['Assigned','Complete','Pending','Overdue','Exception'].map(label=>{
  const box=node('div',label);box.append(node('strong',String(rows.filter(r=>label==='Assigned'||r.status===label).length)));return box;
 }));
 $('evLimits').textContent=rows.filter(r=>!r.historical).length+' rows use current profiles. Date filters exclude unknown assignment dates. Status reflects the latest response.';
 $('evRows').replaceChildren(...rows.map(r=>{
  const tr=node('tr'),p=node('td',r.name),d=node('td',r.title);
  p.append(node('small',r.department));d.append(node('small','Version '+r.version));
  if(r.statement){
   const view=node('details'),name=node('summary','Read statement');
   view.append(name,node('p',r.statement));d.append(view);
  }
  tr.append(p,d,node('td',r.assigned.slice(0,10)||'Unknown'),node('td',r.status),node('td',r.ref||'—'));return tr;
 }));
}
async function evRequest(input){
 const org=data,action=input.action;
 await saveQueue;
 if(saveFailed||data!==org)throw Error('Reload before accessing evidence.');
 const res=await api('/organizations/'+org.id+'/evidence',{method:'POST',body:JSON.stringify(input)});
 if(['certificate','archive','generate'].includes(action))return res.blob();
 const result=await res.json();
 if(result.revision)session.revision=result.revision;
 return result;

}
async function evLoad(){
 const epoch=++evEpoch;
 if($('evidence').hidden)return;
 const org=data;
 evData=null;evOrg=org;$('evBody').hidden=true;
 $('evNote').textContent='Loading evidence…';
 if(!org.id){$('evNote').textContent='Select an organisation first.';return}
 try{
  const b=await evRequest({action:'list'});
  if(epoch!==evEpoch||org!==data)return;
  evData=b;
  clearTimeout(evExpiry);
  if(b.until&&!fullAccess()){
    const expire=()=>{
      if(evData!==b)return;
      if(Date.now()<b.until){evExpiry=setTimeout(expire,Math.min(60000,b.until-Date.now()));return}
      $('evBody').hidden=true;$('evRows').replaceChildren();evData=null;
      $('evNote').textContent='Auditor access expired.';
    };
    expire();
    if(!evData)return;
  }
  $('evNote').textContent=demoMode?'Browser demo · simulated records and local archives only.':'Records for '+org.name+' · confidential';
  $('evDownload').hidden=!b.download;$('evAdmin').hidden=!fullAccess();
  $('evPrivate').checked=false;$('evResult').textContent=$('evCode').value='';
  const departments=b.rows.map(r=>[r.department,r.department]),docs=b.rows.map(r=>[r.doc,r.title+' · v'+r.version]);
  evOptions('evDept',departments,'All departments');evOptions('evDoc',docs,'All policies');
  evOptions('evPerson',b.rows.map(r=>[r.staff,r.name]),'All employees');
  for(const k of ['evStart','evEnd','evStatus'])$(k).value='';
  if(fullAccess()){
   $('evChain').textContent=demoMode?'Simulated activity only.':'Integrity checks passed for the application and export histories. Latest 50 events shown.';
   $('evDays').value=b.days;
   evOptions('evScopeDept',departments,'All departments');evOptions('evScopeDoc',docs,'All policies');
   evOptions('evUser',org.staff.filter(p=>demoMode||p.entraVerified).map(p=>[p.id,p.name]),'Choose staff account');
   $('evTrail').replaceChildren(...b.events.map(e=>node('li',timestamp(e.at)+' · '+e.actor+' · '+e.action+' · '+e.change)));
   $('evPacks').replaceChildren(...b.packs.map(p=>{
    const row=node('p',timestamp(p.at)+' · '+p.count+' assignments · expires '+date(p.expires)+' ');
    const button=node('button','Download ZIP');button.onclick=()=>evRun({action:'archive',key:p.key},'zip');row.append(button);return row;
   }),...(b.packs.length?[]:[node('p','No retained packs.')]));
   $('evGrants').replaceChildren(...b.grants.map(g=>{
    const line=node('p',(staff(g.staff)?.name||g.staff)+' · '+(g.department||'All departments')+' · '+(doc(g.doc)?.title||'All policies')+' · '+(g.until<=Date.now()?'Expired':'Until '+timestamp(g.until))+' ');
    const btn=node('button','Revoke');btn.onclick=()=>evRun({action:'grant',staff:g.staff,revoke:true});line.append(btn);return line;
   }));
  }
  $('evBody').hidden=false;evDraw();
 }catch(e){if(epoch===evEpoch)$('evNote').textContent=e.message}
}
async function evRun(input,ext){
 const org=data;
 if(input.action!=='certificate'&&org!==evOrg)return;
 const message=input.action==='certificate'?$('notice'):$('evNote');
 message.textContent='Preparing evidence…';$('evBuild').disabled=true;
 try{
  const result=await evRequest(input);
  if(org!==data)return;
  if(ext)downloadFile(result,'Evidence-'+new Date().toISOString().slice(0,10)+'-'+crypto.randomUUID().slice(0,8)+'.'+ext);
  if(!ext||ext==='zip'&&input.action==='generate'){
   const before=evFields.map(id=>$(id).value);
   await evLoad();
   if(evData){evFields.forEach((id,i)=>$(id).value=before[i]);evDraw()}
  }
  message.textContent=ext?'Download prepared.':'Settings updated.';
 }catch(e){message.textContent=e.message}
 finally{if(evData)evDraw()}
}
$('evRefresh').onclick=evLoad;
for(const id of [...evFields,'evFormat'])$(id).onchange=evDraw;
$('evBuild').onclick=()=>evRun({action:'generate',filters:evFilter()},$('evFormat').value);
$('evSave').onclick=()=>evRun({action:'retention',days:Number($('evDays').value)});
$('evVerify').onclick=async()=>{
 try{
  const b=await evRequest({action:'list'}),r=b.rows.find(x=>x.ref&&x.ref===$('evCode').value.trim().toUpperCase());
  $('evResult').textContent=r?'Current record · '+r.name+' · '+r.department+' · '+r.title+' v'+r.version+' · '+r.status+' · '+r.completed+(r.fingerprint?' · SHA-256 '+r.fingerprint:' · No historical fingerprint'):'No matching completed response in your current scope.';
 }catch(e){$('evResult').textContent=e.message}
};
$('evForm').onsubmit=e=>{
 e.preventDefault();
 evRun({action:'grant',staff:$('evUser').value,department:$('evScopeDept').value,doc:$('evScopeDoc').value,until:Date.parse($('evUntil').value),details:$('evDetails').checked,download:$('evAllow').checked});
};

const adminNavigation = Array.from(document.querySelectorAll('.admin-nav button[aria-controls]'));
function grants(){return membership().grants || [];}
function roleLabel(){return membership().organizationOwner?'Organization Owner':currentRole()==='owner'?'Platform Owner':labels(membership().roles||['staff']);}
function currentRole() { return membership().role; }
function canOpenSection(section) {
  if(section==='adminOrganizations')return session.owner;
  if(section==='adminRoles'&&membership().organizationOwner)return true;
  return canVisit(currentRole(),section,grants());
}

function showAdminSection(section,focus) {
  if (!canOpenSection(section)) return;
  if (section === 'adminNotifications') void refreshMail();
  for (const button of adminNavigation) {
    const target = button.getAttribute('aria-controls');
    const selected = target === section;
    $(target).hidden = !selected;
    if (selected) { button.setAttribute('aria-current', 'page'); updateHeading(); }
    else button.removeAttribute('aria-current');
  }
  if(section==='evidence')void evLoad();
  void loadActivation(true,focus);
}
for (const button of adminNavigation) {
  button.onclick = () => showAdminSection(button.getAttribute('aria-controls'));
}

function updateHeading() {
  const admin = document.body.classList.contains('admin-mode');
  const current = adminNavigation.find(button => button.getAttribute('aria-current') === 'page');
  $('contextLabel').textContent = admin ? roleLabel() : 'Staff workspace';
  $('heading').textContent = admin ? current?.textContent.trim() || 'Overview' : 'Your acknowledgments';
}
$('quickCreate').onclick = () => $('publish').click();
function departments(){
 return [...new Map(data.staff.filter(p=>p.department).map(p=>[p.department.toLowerCase(),p.department])).values()].sort();
}
function configureAudience(previous){
 const choices=departments();
 if(previous?.department&&!choices.includes(previous.department))choices.push(previous.department);
 $('audience').replaceChildren(new Option('All staff',''),...choices.map(x=>new Option(x,x)));
 $('audience').value=previous?.department||'';
 $('level').replaceChildren(...levels.slice(1).map((x,i)=>new Option(x,i+1)));
 $('level').value=previous?.level||2;
 $('question').value=previous?.question||'';
 $('answer').value=previous?.answer||'';
 $('managerDay').value=previous?.managerDay||5;
 $('officerDay').value=previous?.officerDay||10;
 function preview(){
  $('quiz').hidden=+$('level').value<3;
  $('answer').required=$('question').required=!$('quiz').hidden;
  const count=data.staff.filter(p=>matches(p,{department:$('audience').value})).length;
  $('publishScope').textContent=count+' staff now, plus future matching staff. '+(previous?'This replaces the active version for all previous recipients.':'');
 }
 $('level').onchange=$('audience').onchange=preview;
 preview();
}
function configureStaff(p){
 $('department').value=p.department||'';
 $('deptList').replaceChildren(...departments().map(x=>new Option(x,x)));
 $('contacts').hidden=!fullAccess();
 $('pause').value=p.pauseUntil||'';
 for(const id of ['manager','officer']){
  $(id).replaceChildren(new Option('Unassigned',''),...data.staff.filter(x=>x!==p && (id==='manager'||assigned(x).includes('compliance'))).map(x=>new Option(x.name+(eligible(x)?'':' (inactive)'),x.id)));
  $(id).value=p[id]||'';
 }
}
function drawCentre(){
 if(!data.id||!grants().includes('reports')){
  for(const id of ['ccCounts','ccBars','ccRows','ccGaps','ccTitle'])$(id).replaceChildren();
  $('ccExport').onclick=null;return;
 }
 const rows=data.assignments.filter(a=>!doc(a.doc)?.archived&&staff(a.staff));
 const groups=new Map();
 for(const a of rows){
  const dept=staff(a.staff).department||'Unassigned';
  if(!groups.has(dept))groups.set(dept,[]);
  groups.get(dept).push(a);
 }
 const counts=$('ccCounts'),bars=$('ccBars');
 counts.replaceChildren();bars.replaceChildren();
 const state=a=>a.declinedAt?'Exceptions':resolved(a)?'Complete':a.due<Date.now()?'Overdue':'Pending';
 const show=(items,label)=>{
  $('ccTitle').textContent=label+' · '+items.length;
  $('ccRows').replaceChildren(...items.map(a=>{
   const p=staff(a.staff),d=doc(a.doc),r=node('tr'),action=node('td',state(a));
   const reviewed=a.review?.at===a.declinedAt&&a.declinedAt;
   if(a.declinedAt){
    action.append(node('small',a.declineReason));
    if(reviewed)action.append(node('small','Reviewed · '+a.review.note));
    else if((fullAccess()||p.officer===membership().staffId)&&p.id!==membership().staffId){
     const b=node('button','Record review');
     b.onclick=async()=>{
      const note=prompt('Record follow-up or corrective action. The staff member must still respond.')?.trim();
      if(!note||note.length>500)return;
      try{await saveQueue;const result=await(await api('/organizations/'+data.id+'/reviews/'+a.doc,{method:'POST',body:JSON.stringify({staff:a.staff,note,at:a.declinedAt})})).json();session.revision=result.revision;Object.assign(a,result.record);render()}catch(e){alert(e.message)}
     };
     action.append(b);
    }
   }
   const who=node('td',p.name),what=node('td',d.title+' · v'+d.version);
   who.append(node('small',p.department||'Unassigned'));
   what.append(node('small',levels[d.level||0]));
   const route=node('td',staff(p.manager)?.name||'No manager');
   route.append(node('small',staff(p.officer)?.name||'No officer'));
   if(!resolved(a)&&d.level)route.append(node('small',age(a,Date.now())>=14?'Unresolved · 14+ days':age(a,Date.now())>=d.officerDay?'Officer threshold reached':age(a,Date.now())>=d.managerDay?'Manager threshold reached':'Awaiting response'));
   r.append(who,what,node('td',date(a.due)),route,action);return r;
  }));
  $('ccExport').onclick=()=>downloadFile(new Blob([JSON.stringify({organisation:data.name,generated:new Date(),filter:label,records:items.map(a=>{
   const p=staff(a.staff),{answer,...policy}=doc(a.doc);
   return {employee:p.name,email:p.email,department:p.department,manager:staff(p.manager)?.name,officer:staff(p.officer)?.name,policy,response:a,status:state(a)};
  })},null,2)],{type:'application/json'}),'compliance-evidence.json');
 };
 for(const label of ['Assignments','Complete','Pending','Overdue','Exceptions']){
  const items=rows.filter(a=>label==='Assignments'||state(a)===label);
  const b=node('button',label);b.append(node('strong',String(items.length)));b.onclick=()=>show(items,label);counts.append(b);
 }
 for(const [dept,items] of groups){
  const n=items.filter(resolved).length,b=node('button',dept),bar=node('progress');
  bar.max=items.length;bar.value=n;
  b.append(bar,node('span',n+' / '+items.length+' · '+Math.round(100*n/items.length)+'%'));b.onclick=()=>show(items,dept);bars.append(b);
 }
 const gaps=data.staff.filter(p=>!p.department||!eligible(staff(p.manager))||!eligible(staff(p.officer)));
 $('ccGaps').textContent=gaps.length?'Missing department or unavailable contact · '+gaps.map(p=>p.name).join(', '):'All staff have a department and both contacts.';
 show(rows,'All active assignments');
}

function render() {
  if(!$('evidence').hidden&&data!==evOrg)void evLoad();
  void loadActivation();
  drawCentre();
  updateHeading();
  if ($('deliveryLog').dataset.org !== data.id) {
    $('deliveryLog').dataset.org = data.id;
    $('deliveryLog').replaceChildren();
    $('mailResult').textContent = '';
    if (!$('adminNotifications').hidden) void refreshMail();
  }
  const available = availableOrganizations();
  $('organization').replaceChildren(...(available.length ? available.map((organization) => new Option(organization.name, organization.id)) : [new Option('No active organizations', '')]));
  $('organization').value = data.id;
  $('organization').disabled = available.length < 2;
  $('migrationBackupSection').hidden = !session.owner;
  $('migrationImportForm').hidden = organizations.length > 0;
  for (const button of adminNavigation) button.hidden = !canOpenSection(button.getAttribute('aria-controls'));
  $('settingsContext').textContent = data.id ? data.name : 'Add or restore an organization to configure its settings.';
  $('settingsGrid').hidden = !data.id;
  for (const id of ['importStaff', 'remind', 'publish']) $(id).disabled = !data.id;
  renderOrganizations();
  renderRoster();
  renderRecipientPicker();
  renderAccessRights();
  renderReportPicker();
  $('report').disabled = !data.docs.length;
  renderReportSummary();

  const activeIds = new Set(activeDocuments().map((item) => item.id));
  const activeAssignments = data.assignments.filter((row) => activeIds.has(row.doc));
  const counts = tally(activeAssignments, Date.now());
  const labelsForMetrics = ['Assigned', 'Pending', 'Overdue', 'Complete', 'Declined'];
  const metricIcons = ['<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M3 20v-1a7 5 0 0 1 14 0v1 M17 5q6 3 0 6 M19 15q3 1 2 5"/></svg>', '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2"/></svg>', '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 7v6m0 4v-.2"/></svg>', '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M7 12l3 3 7-7"/></svg>', '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9l6 6m0-6-6 6"/></svg>'];
  const totals = labelsForMetrics.map((label, index) => {
    const item = node('div', '', 'metric');
    const total = label === 'Assigned' ? activeAssignments.length : counts[label];
    const symbol = node('i');
    symbol.innerHTML = metricIcons[index];
    item.append(symbol, node('strong', String(total)), node('span', label));
    return item;
  });
  $('metrics').replaceChildren(...totals);
  $('quickCreate').disabled = $('publish').disabled;
  renderOverviewItems();
  renderDocuments();
  const cards = data.assignments.filter((item) => item.staff === currentStaff).map((item) => {
    const document = doc(item.doc);
    const card = node('div', '', 'card');
    const details = node('div');
    details.append(node('strong', document.title), node('small', 'Version ' + document.version + ' · ' + (document.archived ? 'Archived · ' : '') + status(item) + ' · Due ' + date(item.due)));
    const button = node('button', (acknowledgmentTime(item) && decisionTime(item)) || document.archived ? 'View item' : 'Review item', 'primary');
    button.onclick = () => openReader(item);
    card.append(details, button);
    if(resolved(item)){
     const cert=node('button','Certificate');
     cert.onclick=()=>evRun({action:'certificate',doc:item.doc},'pdf');
     card.append(cert);
    }
    return card;
  });
  $('cards').replaceChildren(...(cards.length ? cards : [node('p', 'No documents assigned.', 'empty')]));
  const settings = notificationSettings(data);
  $('mailSchedule').textContent = 'Reminders ' + cadence(settings) + (settings.unit === 'days' ? ' at 08:00 WAT' : '') + ' · One summary per person. New assignments are notified separately.';
  const recipients = declineRecipients(data);
  $('notificationSettingsSummary').textContent = data.id ? 'Reminders ' + cadence(settings) + ' · ' +
    (recipients.length ? recipients.length + ' configured decline recipient(s)' : 'Declines logged for Admin') : '';
  $('log').replaceChildren(...(data.log.length ? data.log.map((entry) => {
    const item = node('li', entry.message);
    item.append(node('small', timestamp(entry.at)));
    return item;
  }) : [node('li', 'No notifications recorded yet.')]));
}

const lifeLabels={suspend:'Suspend',archive:'Archive',delete:'Schedule deletion',restore:'Restore',leave:'Request transfer and leave'};
function reviewAction(row,org,action){
 const dialog=$('lifeDialog'),form=$('lifeForm'),leaving=action==='leave',sensitive=leaving||action==='delete';
 form.reset();
 $('lifeTitle').textContent=lifeLabels[action]+' · '+row.name;
 $('lifeText').textContent={
  suspend:'Pause access, invitations and reminders until you restore this organization.',
  archive:'Close this workspace and retain its records. Restore it to resume access and reminders.',
  restore:'Reactivate the workspace and resume staff access and scheduled messages. Any pending deletion will be cancelled.',
  delete:'Access stops immediately. After 30 days the app will permanently erase this workspace, its files, responses, audit records and local credentials. External copies and database backups are separate. Restore before the deadline to cancel.',
  leave:'An administrator with an authenticator must accept within seven days. You keep access until acceptance, then leave the workspace. You will retain platform controls, including suspension and deletion.'
 }[action];
 $('lifeNext').replaceChildren(new Option('Select an administrator',''));
 if(leaving)for(const p of org.staff){
  if(assigned(p).includes('admin')&&p.entraVerified&&!p.disabled&&p.active!==false&&p.id!==session.memberships[row.id]?.staffId)
   $('lifeNext').append(new Option(p.name+' · '+p.email,p.id));
 }
 $('lifeNext').required=leaving;$('lifeOwner').hidden=!leaving;
 $('lifeChecks').hidden=!sensitive;
 $('lifeConfirm').required=$('lifeCode').required=sensitive;
 $('lifeNotice').textContent=leaving?'I understand I will leave this workspace upon acceptance.':'I have reviewed retention obligations and confirmed that no hold prevents deletion.';
 $('lifeError').textContent=leaving&&$('lifeNext').options.length===1?'Add and enable another administrator before leaving.':'';
 $('lifeSubmit').textContent=lifeLabels[action];
 $('lifeSubmit').disabled=leaving&&$('lifeNext').options.length===1;
 $('lifeSubmit').className=sensitive?'lifeDanger':'primary';
 form.onsubmit=async event=>{
  event.preventDefault();
  $('lifeSubmit').disabled=true;
  try{
   await saveQueue;
   if(saveFailed)throw Error('Reload before continuing.');
   await api('/admin/lifecycle',{method:'POST',body:JSON.stringify({id:row.id,revision:session.revision,action,name:$('lifeName').value,
    successor:$('lifeNext').value,confirmation:$('lifeConfirm').checked,code:$('lifeCode').value})});
   location.hash='organizations';location.reload();
  }catch(error){$('lifeError').textContent=error.message;$('lifeSubmit').disabled=false;$('lifeCode').value=''}
 };
 dialog.showModal();
}
function renderOrganizations(){
 if(!session.owner)return;
 const rows=(session.directory||[]).map(r=>{
  const o=organizations.find(x=>x.id===r.id);
  return o?{...r,name:o.name,count:o.staff.length}:r;
 });
 for(const o of organizations)if(!rows.some(r=>r.id===o.id))rows.push({id:o.id,name:o.name,count:o.staff.length,status:'active'});
 $('lifeStats').replaceChildren(...[['Organizations',rows.length],['Staff memberships',rows.reduce((n,r)=>n+r.count,0)],['Active',rows.filter(r=>r.status==='active').length],['Pending deletion',rows.filter(r=>r.status==='pending').length]].map(([label,n])=>{
  const box=node('div');box.append(node('strong',String(n)),node('small',label));return box;
 }));
 $('organizationList').replaceChildren(...rows.map(row=>{
  const org=organizations.find(o=>o.id===row.id),card=node('div','','card'),details=node('div'),actions=node('div','','actions');
  const status={active:'Active',suspended:'Suspended',archived:'Archived',pending:'Pending deletion'}[row.status];
  details.append(node('strong',row.name),node('small',status+' · '+row.count+' staff'+(row.left?' · No workspace membership':'')));
  if(row.due)details.append(node('small','Deletion scheduled for '+new Date(row.due).toLocaleString(),'lifeWarning'));
  const button=(text,fn)=>{const b=node('button',text);b.type='button';b.onclick=fn;b.setAttribute('aria-label',text+' '+row.name);actions.append(b);return b};
  if(org){
   details.append(node('small','Reminders '+cadence(notificationSettings(org))));
   button('View staff',()=>{switchOrganization(org,'Viewing '+org.name);showAdminSection('staffRoster')});
   button('Settings',()=>{if(data!==org)switchOrganization(org,'Viewing '+org.name);showAdminSection('adminSettings')});
   if(session.memberships[row.id]?.role==='owner')button('Edit name',()=>openOrganizationForm(org));
  }
  const options={active:['suspend','archive',...(org&&!row.left?['leave']:[]),'delete'],suspended:['restore','archive','delete'],archived:['restore','delete'],pending:['restore']};
  for(const action of options[row.status]){
   const b=button(lifeLabels[action],()=>reviewAction(row,org,action));
   if(action==='delete')b.className='lifeDanger';
  }
  card.append(details,actions);return card;
 }));
}
function hasSavedEntraSettings() {
  const settings = data.entraSettings;
  return Boolean(settings && settings.tenantId === $('entraTenant').value.trim().toLowerCase() &&
    settings.groupId === $('entraGroup').value.trim().toLowerCase());
}

function invalidateEntraPreview() {
  entraPreviewGeneration += 1;
  entraMembers = undefined;
  $('entraResults').hidden = true;
  $('entraPreviewStatus').textContent = '';
  $('entraAddNew').checked = false;
  $('entraPreview').disabled = !hasSavedEntraSettings();
}

function setMethodFields(){
 const m=$('staffMethod').value;
 $('entraObject').hidden=$('entraHelp').hidden=m!=='entra';
 $('methodInfo').textContent=m==='entra'?'An Entra link is required for Microsoft sign-in.':(m==='password'?'Staff set their own password with an emailed code.':'A fresh code is sent to this work email at sign-in.')+' Enable the account under Access rights after saving.';
}
$('staffMethod').onchange=setMethodFields;
$('signPolicy').onsubmit=e=>{
 e.preventDefault();
 const selected=[...$('signPolicy').querySelectorAll('input:checked')].map(x=>x.value);
 if(!selected.length){$('policyInfo').textContent='Choose at least one method.';return}
 const affected=data.staff.filter(p=>loginPolicy(data).includes(loginMethod(p))&&!selected.includes(loginMethod(p)));
 if(affected.length&&!confirm('This will block the current sign-in method for '+affected.length+' staff. Continue?'))return;
 data.signInMethods=selected;
 $('policyInfo').textContent='Check the save status above before inviting staff.';
 save('Sign-in policy saved for '+data.name+'.');
};
function loadOrganizationSettings() {
 $('signOrg').textContent='Organisation code · '+data.id;
 $('policyInfo').textContent='';
 for(const input of $('signPolicy').querySelectorAll('input'))input.checked=loginPolicy(data).includes(input.value);
  $('entraTenant').value = data.entraSettings?.tenantId || '';
  $('entraGroup').value = data.entraSettings?.groupId || '';
  $('entraFile').value = '';
  $('entraSettingsStatus').textContent = data.entraSettings ? 'Tenant and group IDs are saved.' : 'Save both IDs before previewing staff.';
  invalidateEntraPreview();
  const settings = notificationSettings(data);
  selectedRecipientIds = new Set(settings.recipientIds);
  $('recipientSearch').value = '';
  $('weekdays').checked=!!settings.weekdays;
  $('holidays').value=(settings.holidays||[]).join(', ');
  $('reminderInterval').value = settings.interval;
  $('reminderUnit').value = settings.unit;
  $('notificationSettingsError').textContent = '';
}

function renderRecipientCount() {
  const count = data.staff.filter((person) => eligibleRecipient(person) && selectedRecipientIds.has(person.id)).length;
  $('recipientCount').textContent = count + (count === 1 ? ' staff member selected' : ' staff members selected');
}

function renderRecipientPicker(focusId) {
  const search = $('recipientSearch').value.trim().toLowerCase();
  const matches = data.staff.filter((person) => person.name.toLowerCase().includes(search) || person.email?.toLowerCase().includes(search))
    .sort((first, second) => Number(selectedRecipientIds.has(second.id)) - Number(selectedRecipientIds.has(first.id)));
  let focusTarget;
  const choices = matches.map((person) => {
    const choice = node('label', '', 'recipient-choice');
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.disabled = !eligibleRecipient(person);
    checkbox.checked = !checkbox.disabled && selectedRecipientIds.has(person.id);
    if (person.id === focusId) focusTarget = checkbox;
    checkbox.onchange = () => {
      if (checkbox.checked) selectedRecipientIds.add(person.id);
      else selectedRecipientIds.delete(person.id);
      renderRecipientPicker(person.id);
    };
    const details = node('span', person.name);
    details.append(node('small', person.email || 'Work email required'));
    choice.append(checkbox, details);
    return choice;
  });
  $('declineRecipients').replaceChildren(...(choices.length ? choices : [node('p', 'No matching staff.')]));
  renderRecipientCount();
  focusTarget?.focus();
}
$('recipientSearch').oninput = () => renderRecipientPicker();

$('entraSettingsForm').onsubmit = (event) => {
  event.preventDefault();
  const tenantId = $('entraTenant').value.trim().toLowerCase();
  const groupId = $('entraGroup').value.trim().toLowerCase();
  if (!isDirectoryId(tenantId) || !isDirectoryId(groupId)) {
    $('entraSettingsStatus').textContent = 'Enter the tenant and staff group as directory object IDs (GUIDs).';
    return;
  }
  if (!data.id) return;
  data.entraSettings = {tenantId, groupId};
  invalidateEntraPreview();
  $('entraSettingsStatus').textContent = 'Tenant and group IDs saved. Live connection pending.';
  save('Saved Microsoft Entra settings for ' + data.name + '.');
};
$('entraTenant').oninput = $('entraGroup').oninput = () => {
  invalidateEntraPreview();
  $('entraPreview').disabled = true;
  $('entraSettingsStatus').textContent = 'Save the edited IDs before previewing staff.';
};
$('entraFile').onchange = invalidateEntraPreview;
function renderEntraPreview() {
  const matches = reconcileEntraMembers(data, entraMembers);
  const labels = {link: 'Link to existing staff', update: 'Update linked staff', add: 'New staff', review: 'Needs review'};
  const totals = {link: 0, update: 0, add: 0, review: 0};
  $('entraRows').replaceChildren(...matches.map(({member, action, issue}) => {
    totals[action] += 1;
    const row = node('tr');
    const account = node('td', member.name);
    account.append(node('small', member.email));
    const result = node('td', labels[action]);
    if (issue) result.append(node('small', issue));
    row.append(account, result);
    return row;
  }));
  $('entraPreviewStatus').textContent = totals.link + ' to link · ' + totals.update + ' linked profiles to update · ' +
    totals.add + ' potentially new · ' + totals.review + ' need review';
  $('entraApply').disabled = !totals.link && !totals.update && (!totals.add || !$('entraAddNew').checked);
  $('entraResults').hidden = false;
}

$('entraPreviewForm').onsubmit = async (event) => {
  event.preventDefault();
  if (!hasSavedEntraSettings() || $('entraPreview').disabled) return;
  invalidateEntraPreview();
  const generation = entraPreviewGeneration;
  const file = $('entraFile').files[0];
  $('entraPreview').disabled = true;
  $('entraPreviewStatus').textContent = 'Reading directory accounts…';
  try {
    const members = await readEntraMembers(file);
    if (generation !== entraPreviewGeneration) return;
    entraMembers = members;
    renderEntraPreview();
  } catch (error) {
    if (generation === entraPreviewGeneration) $('entraPreviewStatus').textContent = error.message;
  } finally {
    if (generation === entraPreviewGeneration) $('entraPreview').disabled = false;
  }
};
$('entraAddNew').onchange = renderEntraPreview;
$('entraApply').onclick = () => {
  if (!hasSavedEntraSettings() || !entraMembers || $('entraApply').disabled) return;
  const organization = data;
  const {tenantId} = organization.entraSettings;
  const additions = $('entraAddNew').checked;
  const matches = reconcileEntraMembers(organization, entraMembers);
  let linked = 0;
  let added = 0;
  for (const {member, person, action} of matches) {
    if (person && (!manageable(person)||localAccount(person))) continue;
    if (action === 'review' || (action === 'add' && !additions)) continue;
    const entra = {tenantId, objectId: member.objectId};
    if (person) {
      Object.assign(person, {name: member.name, email: member.email, entra});
      linked += 1;
    } else {
      const newStaff = {id: crypto.randomUUID(), name: member.name, email: member.email, entra};
      organization.staff.push(newStaff);
      activeDocuments(organization).forEach((document) => assign(newStaff, document, organization));
      if (organization === data) currentStaff ||= newStaff.id;
      added += 1;
    }
  }
  invalidateEntraPreview();
  $('entraFile').value = '';
  const message = 'Applied group CSV to ' + organization.name + '. Updated or linked ' + linked + ' existing staff and added ' + added + ' new staff.';
  $('entraPreviewStatus').textContent = message;
  save(message);
};

function renderRoster() {
  $('rosterTitle').textContent = data.id ? 'Staff roster · ' + data.name + ' (' + data.staff.length + ')' : 'Staff roster';
  const search = $('rosterSearch').value.trim().toLowerCase();
  const matches = data.staff.filter(manageable).filter((person) => person.name.toLowerCase().includes(search) || person.email?.includes(search));
  rosterPage = Math.max(0, Math.min(rosterPage, Math.ceil(matches.length / pageSize) - 1));
  const offset = rosterPage * pageSize;
  $('rosterRows').replaceChildren(...matches.slice(offset, offset + pageSize).map((person) => {
    const row = node('tr');
    const actions = node('td');
    const edit = node('button', 'Edit');
    edit.setAttribute('aria-label', 'Edit staff member ' + person.name);
    edit.onclick = () => openStaffEditor(person);
    actions.append(edit);
    const blocked=person.disabled||person.active===false?'Inactive staff member':
      !person.email?'Add work email to invite':
      !loginPolicy(data).includes(loginMethod(person))?'Choose an allowed sign-in method':
      !localAccount(person)&&!person.entra?.objectId?'Link Microsoft Entra account to invite':'';
    if(blocked)actions.append(node('small',blocked));
    else {
      const org=data;
      const rowState=org===ivOrg&&ivState?(ivState.rows[person.id]||{unavailable:true}):null;
      const label=rosterAction(person.entraVerified,rowState,person.id===membership().staffId);
      const invite=node('button',label);
      invite.disabled=['You','Checking status…','Status unavailable','Active ✓','Queued'].includes(label);
      invite.onclick=async()=>{
        await saveQueue;
        if(saveFailed||org!==data)return;
        if(person.entraVerified)return showAdminSection('invites',person.id);
        const account=localAccount(person)?'':'\nTenant: '+person.entra.tenantId+'\nObject: '+person.entra.objectId;
        const sendInvite=rowState?.pendingInvitation===true;
        const prompt=sendInvite
          ?'Send invitation to '+person.name+' ('+person.email+')?\nThey will be able to sign in using '+loginNames[loginMethod(person)]+'.'
          :'Enable '+loginNames[loginMethod(person)]+' for '+person.name+' ('+person.email+') without sending an invitation?'+account+'\nConfirm you have verified this account.';
        if(!confirm(prompt))return;
        invite.disabled=true;
        try{
          const result=await (await api('/organizations/'+org.id+'/staff-access/'+person.id,{
            method:'PUT',body:JSON.stringify({revision:session.revision,enabled:true,invite:sendInvite})
          })).json();
          session.revision=result.revision;
          person.entraVerified=result.verified;
          render();
          $('notice').textContent=sendInvite?person.name+' · '+result.invitation:'Sign-in enabled for '+person.name+'. You can now send an invitation.';
        }catch(err){invite.disabled=false;$('notice').textContent=err.message}
      };
      actions.append(invite);
      if(label==='Active ✓'&&loginMethod(person)==='password'){
        const reset=node('button','Send password reset');
        reset.onclick=async()=>{
          if(org!==data||!confirm('Send a password reset code to '+person.email+'?'))return;
          reset.disabled=true;
          try{
            const response=await fetch('/auth/code',{method:'POST',headers:{'Content-Type':'application/json','X-Acknowledgment-Request':'1'},
              body:JSON.stringify({org:org.id,email:person.email,purpose:'reset'})});
            const result=await response.json();
            $('notice').textContent=result.message||result.error||'Check the reset request status.';
          }catch{$('notice').textContent='Could not confirm the reset request.'}
          finally{reset.disabled=false}
        };
        actions.append(reset);
      }
    }
    const name = node('td', person.name);
    name.append(node('small',loginNames[loginMethod(person)]+(loginPolicy(data).includes(loginMethod(person))?'':' · Blocked by policy')));
    if (person.entra) name.append(node('small', 'Entra object ID on file'));
    name.append(node('small',[person.department,staff(person.manager)?.name,staff(person.officer)?.name].filter(Boolean).join(' · ')));
    row.append(name, node('td', person.email || 'Email missing'), actions);
    return row;
  }));
  $('rosterPageInfo').textContent = matches.length ? (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + ' of ' + matches.length + ' staff' : 'No matching staff.';
  $('rosterPrevious').disabled = rosterPage === 0;
  $('rosterNext').disabled = offset + pageSize >= matches.length;
}

function fullAccess(){return ['owner','admin'].includes(currentRole());}
function manageable(p){if(membership().protectedId===p.id) return false;return fullAccess() || (!p.restricted && ordinary(p));}
function labels(ids){const names=catalog(data);return ids.map(id=>names[id]||id).join(' · ');}
function choices(container,entries,selected){
  $(container).replaceChildren(...Object.entries(entries).map(([id,title])=>{
    const label=node('label','','check');
    const check=node('input');check.type='checkbox';check.value=id;check.checked=selected.includes(id);
    label.append(check,document.createTextNode(title));return label;
  }));
}
function checked(container){return [...$(container).querySelectorAll('input:checked')].map(c=>c.value);}
function editGrants(person){
  if(!fullAccess()) return;
  const {staff:base,...options}=catalog(data);
  $('grantTitle').textContent='Roles for '+person.name;
  choices('grantList',options,assigned(person));
  $('grantForm').onsubmit=e=>{
    e.preventDefault();
    const ids=checked('grantList');
    person.roles=ids.length?ids:['staff'];
    delete person.accessRole;
    $('grantDialog').close();
    save('Updated roles for '+person.name+'.');
  };
  $('grantDialog').showModal();
}
function renderCustomRoles(){
  $('newRole').disabled=!data.id;
  if(currentRole()!=='owner'&&!membership().organizationOwner) return;
  const list=data.customRoles||[];
  $('roleList').replaceChildren(...(list.length?list.map(role=>{
    const card=node('div','','card'),info=node('div'),actions=node('div','','actions');
    const count=data.staff.filter(p=>assigned(p).includes(role.id)).length;
    info.append(node('strong',role.name+' · '+count+' assigned'),node('small',role.permissions.map(id=>permissions[id]).join(' · ')));
    const edit=node('button','Edit'),remove=node('button','Delete');
    edit.onclick=()=>editCustom(role);remove.disabled=count>0;
    remove.title=count?'Unassign this role first':'Delete role';
    remove.onclick=()=>{
      if(!confirm('Delete '+role.name+'?')) return;
      data.customRoles=list.filter(r=>r!==role);save('Role deleted.');
    };
    actions.append(edit,remove);card.append(info,actions);return card;
  }):[node('p','No custom roles yet. Use New role to choose permissions.','empty')]));
}
$('newRole').onclick=()=>editCustom();
function editCustom(role){
  if(currentRole()!=='owner'&&!membership().organizationOwner) return;
  $('roleError').textContent='';
  $('roleName').value=role?.name||'';
  choices('permissionList',permissions,role?.permissions||[]);
  $('roleForm').onsubmit=e=>{
    e.preventDefault();
    const name=$('roleName').value.trim(), ids=checked('permissionList');
    const duplicate=Object.entries({...catalog(data),owner:'Platform Owner',orgOwner:'Organization Owner'}).some(([id,n])=>id!==role?.id && n.toLowerCase()===name.toLowerCase());
    if(!name||duplicate||!ids.length){$('roleError').textContent='Choose a unique name and at least one permission.';return;}
    if(role) Object.assign(role,{name,permissions:ids});
    else (data.customRoles ||= []).push({id:'custom-'+crypto.randomUUID(),name,permissions:ids});
    $('roleDialog').close();save('Saved role '+name+'.');
  };
  $('roleDialog').showModal();
}

function renderAccessRights() {
  const limited = !fullAccess();
  renderCustomRoles();
  const panel = document.querySelector('.access-rights');
  if (limited) $('adminAccess').append(panel);
  else $('accessHome').after(panel);
  $('accessHelp').hidden = limited;
  $('roleGuide').hidden = limited;
  $('accessRightsTitle').textContent = limited ? 'Manage staff and partner sign-in' : 'Access rights';
  const search = $('accessSearch').value.trim().toLowerCase();
  const matches = data.staff.filter(person => !limited || manageable(person)).filter((person) => person.name.toLowerCase().includes(search) || person.email?.toLowerCase().includes(search));
  accessPage = Math.max(0, Math.min(accessPage, Math.ceil(matches.length / pageSize) - 1));
  const offset = accessPage * pageSize;
  $('accessRows').replaceChildren(...matches.slice(offset, offset + pageSize).map((person) => {
    const row = node('tr');
    const identity = node('td', person.name);
    identity.append(node('small', (person.email || 'Email missing')+' · '+loginNames[loginMethod(person)]));
    const roleCell = node('td');
    if (membership().protectedId===person.id || (membership().organizationOwner&&membership().staffId===person.id) || (session.owner && membership().staffId===person.id)) {
      row.append(identity,node('td',membership().organizationOwner?'Organization Owner':'Platform Owner'),node('td','Protected'));
      return row;
    }
    const role = node('button',labels(assigned(person)));
    role.setAttribute('aria-label','Roles for '+person.name);
    role.onclick=()=>editGrants(person);
    roleCell.append(limited ? labels(assigned(person)) : role);
    const action = node('td');
    if (person.entra||localAccount(person)) {
      const control = node('button', person.entraVerified ? 'Disable sign-in' : 'Enable sign-in');
      control.setAttribute('aria-label', control.textContent + ' for ' + person.name);
      control.title = localAccount(person)?person.email:person.entra.tenantId + ' / ' + person.entra.objectId;
      control.onclick = async () => {
        const organizationId = data.id;
        const enabled = !person.entraVerified;
        if(enabled&&localAccount(person)&&!confirm('Enable '+loginNames[loginMethod(person)]+' for '+person.email+'?'))return;
        if (enabled && !localAccount(person) && !confirm('Enable access for the verified Entra account for ' + person.name + '?\nTenant: ' + person.entra.tenantId + '\nObject: ' + person.entra.objectId)) return;
        await saveQueue;
        if (saveFailed) return;
        control.disabled = true;
        try {
          const result = await (await api('/organizations/' + organizationId + '/staff-access/' + person.id, {
            method: 'PUT', body: JSON.stringify({enabled, invite:false, revision: session.revision})
          })).json();
          person.entraVerified = result.verified;
          session.revision = result.revision;
          $('notice').textContent = 'Sign-in ' + (enabled ? 'enabled' : 'disabled') + ' for ' + person.name + '.';
          render();
        } catch (error) {
          $('notice').textContent = error.message;
          control.disabled = false;
        }
      };
      action.append(control);
    } else {
      action.append(node('small', 'Link Entra account first'));
    }
    row.append(identity, roleCell, action);
    return row;
  }));
  $('accessPageInfo').textContent = matches.length ? (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + ' of ' + matches.length + ' staff' : 'No matching staff.';
  $('accessPrevious').disabled = accessPage === 0;
  $('accessNext').disabled = offset + pageSize >= matches.length;
}

$('accessSearch').oninput = () => { accessPage = 0; renderAccessRights(); };
$('accessPrevious').onclick = () => { accessPage -= 1; renderAccessRights(); };
$('accessNext').onclick = () => { accessPage += 1; renderAccessRights(); };

$('notificationSettingsForm').onsubmit = (event) => {
  event.preventDefault();
  if (!data.id) return;
  const recipientIds = data.staff.filter((person) => eligibleRecipient(person) && selectedRecipientIds.has(person.id)).map((person) => person.id);
  const interval = Number($('reminderInterval').value);
  const unit = $('reminderUnit').value;
  if (!Number.isSafeInteger(interval) || interval < 1 || !Number.isSafeInteger(reminderInterval({interval, unit}))) {
    $('notificationSettingsError').textContent = 'Enter a valid whole number of hours or days.';
    $('reminderInterval').focus();
    return;
  }
  const holidays=$('holidays').value.split(',').map(x=>x.trim()).filter(Boolean);
  if(holidays.some(x=>!/^\d{4}-\d{2}-\d{2}$/.test(x)||!Number.isFinite(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)){alert('Enter valid dates separated by commas, using YYYY-MM-DD.');return}
  data.notificationSettings = {recipientIds, interval, unit,weekdays:$('weekdays').checked,holidays};
  const message = 'Saved notification settings for ' + data.name + '.';
  $('notificationSettingsError').textContent = message;
  save(message);
};

$('refreshRoster').onclick=()=>loadActivation();
$('addStaff').onclick=()=>openStaffEditor({id:crypto.randomUUID(),name:''});
function openStaffEditor(person) {
  configureStaff(person);
  $('staffSave').textContent=person.name?'Save staff member':'Save without invitation';
  $('staffInvite').hidden=!!person.name;
  const options=loginPolicy(data);
  const original=loginMethod(person);
  $('staffMethod').replaceChildren(...options.map(m=>new Option(loginNames[m],m)));
  if(person.name&&!options.includes(original))$('staffMethod').add(new Option(loginNames[original]+' (blocked by policy)',original));
  $('staffMethod').value=person.name?original:options[0];
  setMethodFields();
  $('editStaffTitle').textContent=person.name?'Edit staff member':'Add staff member';
  $('linkObject').value=person.entra?.objectId || '';
  staffToEdit = {organization: data, person};
  $('editStaffOrganization').textContent = data.name;
  $('editStaffName').value = person.name;
  $('editStaffEmail').value = person.email || '';
  $('editStaffError').textContent = '';
  $('editStaffDialog').showModal();
}

$('editStaffForm').onsubmit = (event) => {
  event.preventDefault();
  const {organization, person} = staffToEdit;
  const name = $('editStaffName').value.trim();
  const email = $('editStaffEmail').value.trim().toLowerCase();
  if (!name || !isValidEmail(email)) {
    $('editStaffError').textContent = 'Enter a name and a valid work email.';
    return;
  }
  if (organization.staff.some((item) => item !== person && item.email?.toLowerCase() === email)) {
    $('editStaffError').textContent = 'Another staff member in this organization already uses that email.';
    $('editStaffEmail').focus();
    return;
  }
  const chosen=$('staffMethod').value;
  if(!loginPolicy(organization).includes(chosen)){$('editStaffError').textContent='Choose an allowed method.';return}
  const changed=chosen!==loginMethod(person)||chosen!=='entra'&&person.email!==email;
  if(changed&&person.name&&!confirm('Changing these credentials requires a new sign-in approval and may require new password setup. Continue?'))return;
  const objectId=chosen==='entra'?$('linkObject').value.trim().toLowerCase():'';
  if(objectId && (!organization.entraSettings?.tenantId || !isDirectoryId(objectId) || organization.staff.some(p=>p!==person && p.entra?.objectId?.toLowerCase()===objectId))){
    $('editStaffError').textContent='Use a unique object ID from the configured tenant.';return;
  }
  const creating=!organization.staff.includes(person);
  const invite=creating&&event.submitter===$('staffInvite');
  if(creating&&chosen==='entra'){
    if(invite&&!objectId){
      $('editStaffError').textContent='Enter the verified Microsoft Entra object ID or save without invitation.';return;
    }
    if(objectId&&!confirm('Confirm the Microsoft account for '+email+'\nTenant: '+organization.entraSettings.tenantId+'\nObject: '+objectId))return;
  }
  if((person.entra?.objectId?.toLowerCase()||'')!==objectId){
    person.entraVerified=false;
    if(objectId) person.entra={tenantId:organization.entraSettings.tenantId,objectId};
    else delete person.entra;
  }
  if(changed)person.entraVerified=false;
  if(chosen!=='entra'||person.signIn)person.signIn=chosen;
  person.department=$('department').value.trim();
  if(fullAccess())Object.assign(person,{manager:$('manager').value,officer:$('officer').value,pauseUntil:$('pause').value});
  person.name = name;
  person.email = email;
  if(!organization.staff.includes(person)){
    organization.staff.push(person);
    activeDocuments(organization).forEach(doc=>assign(person,doc,organization));
  }
  activeDocuments(organization).filter(d=>d.department&&matches(person,d)).forEach(d=>assign(person,d,organization));
  $('editStaffDialog').close();
  if(creating&&(chosen!=='entra'||objectId)){
    person.entraVerified=true;
    save('Saved '+name+'. '+(invite?'Invitation scheduled. Check Invitations for delivery status.':'Sign-in enabled. No invitation sent.'),{org:organization.id,id:person.id,sendEmail:invite});
  }else save('Saved staff details for ' + name + '.');
};

function renderDocuments() {
  const selected = doc(openDocument);
  $('documentList').hidden = Boolean(selected);
  $('lifecycleControls').hidden = Boolean(selected);
  $('documentDetail').hidden = !selected;
  if (selected) {
    $('detailTitle').textContent = selected.title;
    $('detailVersion').textContent = 'Version ' + selected.version + ' · ' + contentType(selected) + ' · ' + (selected.archived ? 'Archived' : 'Active');
    const versions = data.docs.filter((item) => family(item) === family(selected));
    $('versionHistory').replaceChildren(...versions.map((item) => new Option('Version ' + item.version + (item.archived ? ' · Archived' : ' · Active'), item.id)));
    $('versionHistory').value = selected.id;
    const hasOtherActiveVersion = versions.some((item) => item !== selected && !item.archived);
    $('archiveItem').textContent = selected.archived ? 'Restore version' : 'Archive version';
    $('archiveItem').hidden = selected.archived && hasOtherActiveVersion;
    renderStaffRows();
    return;
  }
  const now = Date.now();
  const lifecycle = $('lifecycle').value;
  const cards = data.docs.filter((item) => lifecycle === 'all' || Boolean(item.archived) === (lifecycle === 'archived')).map((document) => {
    const assignments = data.assignments.filter((item) => item.doc === document.id);
    const totals = tally(assignments, now);
    const card = node('div', '', 'card');
    const details = node('div');
    const title = node('a', document.title, 'card-title');
    title.href = '#documentDetail';
    title.dataset.document = document.id;
    const summary = totals.Acknowledged + ' of ' + assignments.length + ' acknowledged · ' +
      totals.Agreed + ' agreed · ' + totals.Declined + ' declined · ' + totals.Unanswered + ' awaiting agreement response';
    details.append(title, node('small', 'Version ' + document.version + ' · ' + contentType(document) + (document.archived ? ' · Archived' : '')), node('small', summary));
    const button = node('button', 'View staff');
    button.setAttribute('aria-label', 'View staff for ' + document.title + ' version ' + document.version);
    const showStaff = () => showDocumentDetail(document.id);
    title.onclick = (event) => { event.preventDefault(); showStaff(); };
    button.onclick = showStaff;
    card.append(details, button);
    return card;
  });
  $('documentList').replaceChildren(...(cards.length ? cards : [node('p', lifecycle === 'archived' ? 'No archived items.' : 'No acknowledgment items in this view.', 'empty')]));
}

function showDocumentDetail(id) {
  openDocument = id;
  resetStaffFilters();
  renderDocuments();
  $('detailTitle').focus();
}

function resetStaffFilters() {
  staffPage = 0;
  $('staffSearch').value = '';
  $('statusFilter').value = '';
}

function renderStaffRows() {
  const search = $('staffSearch').value.trim().toLowerCase();
  const filter = $('statusFilter').value;
  const now = Date.now();
  const matches = filterStaffAssignments(openDocument, search, filter, now);
  staffPage = Math.max(0, Math.min(staffPage, Math.ceil(matches.length / pageSize) - 1));
  const offset = staffPage * pageSize;
  $('rows').replaceChildren(...matches.slice(offset, offset + pageSize).map((item) => staffResponseRow(item, now)));
  $('pageInfo').textContent = matches.length ? (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + ' of ' + matches.length + ' staff' : 'No matching staff.';
  $('previousPage').disabled = staffPage === 0;
  $('nextPage').disabled = offset + pageSize >= matches.length;
}

function filterStaffAssignments(itemId, search, filter, now) {
  const matchesFilter = (item) => {
    if (filter === 'unanswered') return !decisionTime(item);
    if (filter === 'Acknowledged') return Boolean(acknowledgmentTime(item));
    if (filter === 'Agreed') return Boolean(agreementTime(item));
    return !filter || status(item, now) === filter;
  };
  return data.assignments.filter((item) => {
    if (item.doc !== itemId || !matchesFilter(item)) return false;
    const person = staff(item.staff);
    return person.name.toLowerCase().includes(search) || person.email?.includes(search);
  });
}

function staffResponseRow(item, now) {
  const row = node('tr');
  const badge = node('td');
  const state = status(item, now);
  badge.append(node('span', state, 'badge ' + state.toLowerCase()));
  const person = staff(item.staff);
  const name = node('td', person.name);
  if (person.email) name.append(node('small', person.email));
  const acknowledged = acknowledgmentTime(item);
  const decision = decisionTime(item);
  row.append(name, node('td', date(item.due)), badge, node('td', acknowledged ? timestamp(acknowledged) : '—'),
    node('td', response(item) + (decision ? ' · ' + timestamp(decision) : '')),
    node('td', item.declineReason || '—', 'decline-reason'));
  return row;
}

function assign(person, document, organization = data) {
  if(!matches(person,document)||organization.assignments.some(a=>a.staff===person.id&&a.doc===document.id))return;
  organization.assignments.push({assignedAt:Date.now(),staff: person.id, doc: document.id, due: Date.now() + 7 * day});
  organization.log.unshift({at: Date.now(), message: 'Assigned to ' + person.name + ' · ' + document.title});
}

function csvCell(value) {
  let cell = String(value);
  // Keep user-entered document text from being interpreted as a spreadsheet formula.
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+@\-\t\r\n]/.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

function acknowledgmentReport(now, documents) {
  const rows = [[
    'Row type', 'Document', 'Version', 'Assigned staff', 'Acknowledged staff',
    'Pending staff', 'Overdue staff', 'Staff member', 'Status', 'Due at (UTC)', 'Acknowledged at (UTC)', 'Organization', 'Email', 'Item status', 'Content type', 'Confirmation type',
    'Agreed staff', 'Declined staff', 'No response staff', 'Response', 'Responded at (UTC)', 'Decline reason', 'Previous agreement responses'
  ]];
  for (const document of documents) {
    const assignments = data.assignments.filter((item) => item.doc === document.id);
    const totals = tally(assignments, now);
    const details = assignments.map((item) => {
      const state = status(item, now);
      return [
        'Staff detail', document.title, document.version, '', '', '', '', staff(item.staff).name, state,
        new Date(item.due).toISOString(), acknowledgmentTime(item) ? new Date(acknowledgmentTime(item)).toISOString() : '', data.name, staff(item.staff).email || '',
        document.archived ? 'Archived' : 'Active', contentType(document), levels[document.level]||confirmationType,
        '', '', '', response(item), decisionTime(item) ? new Date(decisionTime(item)).toISOString() : '', item.declineReason || '',
        (item.agreementHistory || []).map((entry) => entry.response + ' · ' + new Date(entry.at).toISOString() + (entry.reason ? ' · ' + entry.reason : '')).join('\n')
      ];
    });
    rows.push([
      'Document summary', document.title, document.version, assignments.length,
      totals.Acknowledged, totals.Pending, totals.Overdue, '', '', '', '', data.name, '', document.archived ? 'Archived' : 'Active', contentType(document), levels[document.level]||confirmationType,
      totals.Agreed, totals.Declined, totals.Unanswered, '', '', '', ''
    ], ...details);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function downloadFile(file, filename) {
  const url = URL.createObjectURL(file);
  const link = node('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderOverviewItems() {
  const search = $('overviewSearch').value.trim().toLowerCase();
  const filter = $('overviewStatus').value;
  const documents = data.docs.filter((document) => document.title.toLowerCase().includes(search) &&
    (!filter || Boolean(document.archived) === (filter === 'archived')));
  $('overviewItems').hidden = !documents.length;
  $('overviewEmpty').hidden = Boolean(documents.length);
  $('overviewEmpty').textContent = data.docs.length ? 'No items match your search and status filter.' : 'No acknowledgment items for this organization.';
  $('overviewCount').textContent = data.docs.length ? documents.length + ' of ' + data.docs.length + (data.docs.length === 1 ? ' item' : ' items') : '';
  const groups = new Map(documents.map((document) => [document.id, []]));
  for (const assignment of data.assignments) groups.get(assignment.doc)?.push(assignment);
  const now = Date.now();
  $('overviewRows').replaceChildren(...documents.map((document) => {
    const group = groups.get(document.id);
    const counts = tally(group, now);
    const row = node('tr');
    const title = node('th');
    title.scope = 'row';
    const link = node('a', document.title, 'card-title');
    link.href = '#reportSummary';
    link.onclick = (event) => {
      event.preventDefault();
      $('reportTitleSearch').value = '';
      renderReportPicker();
      $('reportDocument').value = document.id;
      resetReportStaffFilters();
      renderReportSummary();
      showAdminSection('adminReports');
      $('reportDocument').focus();
    };
    title.append(link, node('small', 'Version ' + document.version + ' · ' + contentType(document) + (document.archived ? ' · Archived' : '')));
    row.append(title, ...[group.length, counts.Acknowledged, counts.Agreed, counts.Declined, counts.Unanswered, counts.Overdue]
      .map((value) => node('td', String(value))));
    ['Assigned', 'Acknowledged', 'Agreed', 'Declined', 'No agreement response', 'Overdue'].forEach((label, i) => {
      row.cells[i + 1].dataset.label = label;
    });
    if (group.length) {
      const bar = node('progress');
      bar.max = group.length;
      bar.value = counts.Acknowledged;
      bar.setAttribute('aria-label', document.title + ' acknowledgment progress');
      row.cells[2].append(bar);
    }
    return row;
  }));
}

$('overviewSearch').oninput = $('overviewStatus').onchange = renderOverviewItems;

function matchingReportTitles() {
  const query = $('reportTitleSearch').value.trim().toLowerCase();
  return data.docs.filter((document) => document.title.toLowerCase().includes(query));
}

function renderReportPicker() {
  const picker = $('reportDocument');
  const selected = doc(picker.value)?.id || '';
  const matches = matchingReportTitles();
  const matchingIds = new Set(matches.map((document) => document.id));
  const labels = new Map();
  const options = [];
  for (const document of data.docs) {
    const label = document.title + ' · Version ' + document.version + (document.archived ? ' · Archived' : '');
    const occurrence = (labels.get(label) || 0) + 1;
    labels.set(label, occurrence);
    const match = matchingIds.has(document.id);
    if (!match && document.id !== selected) continue;
    const optionLabel = label + (occurrence === 1 ? '' : ' (' + occurrence + ')');
    options.push(new Option(optionLabel + (match ? '' : ' · Selected'), document.id));
  }
  picker.replaceChildren(new Option('All items', ''), ...options);
  picker.value = selected;
  $('reportTitleMatches').textContent = $('reportTitleSearch').value.trim() ?
    (matches.length ? matches.length + (matches.length === 1 ? ' matching title' : ' matching titles') : 'No titles match your search.') : '';
}

$('reportTitleSearch').oninput = renderReportPicker;
$('reportTitleSearch').onkeydown = (event) => {
  if (event.key !== 'Enter' || !event.currentTarget.value.trim()) return;
  const [first, second] = matchingReportTitles();
  if (!first) return;
  const picker = $('reportDocument');
  if (!second) {
    picker.value = first.id;
    picker.onchange();
  }
  picker.focus();
};

function renderReportSummary() {
  const selected = doc($('reportDocument').value);
  $('reportSummary').hidden = !selected;
  $('reportSelectionHint').hidden = Boolean(selected);
  renderReportStaff();
  if (!selected) {
    $('reportSelectionHint').textContent = data.docs.length ? 'Select a document or request to see its summary and staff report.' :
      data.id ? 'No acknowledgment items for ' + data.name + '.' : 'Select an organization to view its reports.';
    return;
  }

  $('reportScope').textContent = data.name + ' · ' + selected.title + ' · Version ' + selected.version + (selected.archived ? ' · Archived' : '');
  const assignments = data.assignments.filter((item) => item.doc === selected.id);
  const now = Date.now();
  const totals = tally(assignments, now);
  const metrics = [
    ['Assigned', assignments.length],
    ['Complete', totals.Complete],
    ['Pending', totals.Pending],
    ['Overdue', totals.Overdue],
    ['Declined', totals.Declined]
  ];
  $('reportMetrics').replaceChildren(...metrics.map(([label, value]) => {
    const metric = node('div', '', 'metric');
    metric.append(node('strong', String(value)), node('span', label));
    if (label === 'Complete' && assignments.length) {
      const progress = node('progress');
      progress.max = assignments.length;
      progress.value = value;
      progress.setAttribute('aria-label', 'Completed assignments');
      metric.append(progress);
    }
    return metric;
  }));
  $('reportResponseTotals').textContent = totals.Acknowledged + ' acknowledged · ' + totals.Agreed + ' agreed · ' +
    totals.Unanswered + ' with no agreement response';
}

function resetReportStaffFilters() {
  reportStaffPage = 0;
  $('reportStaffSearch').value = '';
  $('reportStatusFilter').value = '';
}

function renderReportStaff() {
  const document = doc($('reportDocument').value);
  $('reportDetail').hidden = !document;
  if (!document) return;
  $('reportDetailTitle').textContent = 'Staff report for ' + document.title;
  $('reportDetailVersion').textContent = 'Version ' + document.version + ' · ' + contentType(document) + (document.archived ? ' · Archived' : '');
  const now = Date.now();
  const search = $('reportStaffSearch').value.trim().toLowerCase();
  const matches = filterStaffAssignments(document.id, search, $('reportStatusFilter').value, now);
  reportStaffPage = Math.max(0, Math.min(reportStaffPage, Math.ceil(matches.length / pageSize) - 1));
  const offset = reportStaffPage * pageSize;
  $('reportStaffRows').replaceChildren(...matches.slice(offset, offset + pageSize).map((item) => staffResponseRow(item, now)));
  $('reportStaffPageInfo').textContent = matches.length ? (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + ' of ' + matches.length + ' staff' : 'No matching staff.';
  $('reportStaffPrevious').disabled = reportStaffPage === 0;
  $('reportStaffNext').disabled = offset + pageSize >= matches.length;
}

$('reportDocument').onchange = () => {
  resetReportStaffFilters();
  renderReportPicker();
  renderReportSummary();
};
$('reportStaffSearch').oninput = $('reportStatusFilter').onchange = () => {
  reportStaffPage = 0;
  renderReportStaff();
};
$('reportStaffPrevious').onclick = () => { reportStaffPage -= 1; renderReportStaff(); };
$('reportStaffNext').onclick = () => { reportStaffPage += 1; renderReportStaff(); };
function downloadReport(selectedDocument) {
  const now = Date.now();
  const documents = selectedDocument ? [selectedDocument] : data.docs;
  const file = new Blob(['\uFEFF', acknowledgmentReport(now, documents)], {type: 'text/csv;charset=utf-8'});
  const documentName = selectedDocument
    ? (selectedDocument.title + '-v' + selectedDocument.version).toLowerCase().replace(/[^\p{L}\p{N}.-]+/gu, '-').slice(0, 100)
    : 'all-documents';
  downloadFile(file, 'acknowledgment-report-' + documentName + '-' + new Date(now).toISOString().slice(0, 10) + '.csv');
}
$('report').onclick = () => downloadReport(doc($('reportDocument').value));
$('detailReport').onclick = () => {
  const document = doc(openDocument);
  if (document) downloadReport(document);
};
$('migrationBackup').onclick = async () => {
  if (!session.owner) return;
  const button = $('migrationBackup');
  const status = $('migrationBackupStatus');
  button.disabled = true;
  status.textContent = 'Preparing the backup…';
  try {
    const backup = await createMigrationBackup({organizations, selected: data.id, builtInDocuments: {policy: sample}},
      (id, organizationId) => readOrWritePdf(id, null, organizationId));
    downloadFile(backup.blob, 'staff-acknowledgments-migration-' + new Date().toISOString().slice(0, 10) + '.json');
    status.textContent = backup.missingFiles.length
      ? 'Backup downloaded. ' + backup.missingFiles.length + ' attachment(s) unavailable in this browser are listed in the backup.'
      : 'Backup downloaded with ' + backup.attachmentCount + ' attachment(s).';
  } catch {
    status.textContent = 'The migration backup could not be created in this browser.';
  } finally {
    button.disabled = false;
  }
};
$('migrationImportForm').onsubmit = async (event) => {
  event.preventDefault();
  if (!session.owner) return;
  const button = event.currentTarget.querySelector('button[type=submit]');
  button.disabled = true;
  $('migrationImportStatus').textContent = 'Checking and importing the backup…';
  try {
    const file = $('migrationFile').files[0];
    const result = await (await api('/admin/migration', {method: 'POST', body: file})).json();
    $('migrationImportStatus').textContent = 'Imported ' + result.organizations + ' organization(s) and ' + result.staff + ' staff. Reloading…';
    location.reload();
  } catch (error) {
    $('migrationImportStatus').textContent = error.message;
    button.disabled = false;
  }
};

function switchOrganization(organization, message) {
  data = organization;
  currentStaff = membership().staffId || '';
  openDocument = '';
  resetStaffFilters();
  rosterPage = 0;
  accessPage = 0;
  $('rosterSearch').value = '';
  $('accessSearch').value = '';
  $('reportDocument').value = '';
  $('reportTitleSearch').value = '';
  $('overviewSearch').value = '';
  $('overviewStatus').value = '';
  resetReportStaffFilters();
  $('lifecycle').value = 'active';
  loadOrganizationSettings();
  $('notice').textContent = message;
  view();
}

$('organization').onchange = (event) => {
  const organization = availableOrganizations().find((item) => item.id === event.target.value);
  if (organization) switchOrganization(organization, 'Switched to ' + organization.name + '.');
};
function openOrganizationForm(organization) {
  editingOrganization = organization;
  $('organizationName').value = organization?.name || '';
  $('organizationFormTitle').textContent = organization ? 'Edit organization name' : 'Add organization';
  $('organizationSubmit').textContent = organization ? 'Save name' : 'Create organization';
  $('organizationError').textContent = '';
  $('organizationDialog').showModal();
}
$('addOrganization').onclick = () => openOrganizationForm();
$('organizationForm').onsubmit = (event) => {
  event.preventDefault();
  const name = $('organizationName').value.trim();
  if (!name || organizations.some((item) => item !== editingOrganization && item.name.toLowerCase() === name.toLowerCase())) {
    $('organizationError').textContent = name ? 'That organization name is already in use.' : 'Enter an organization name.';
    return;
  }
  if (editingOrganization) {
    editingOrganization.name = name;
    $('organizationDialog').close();
    save('Saved organization name: ' + name + '.');
    return;
  }
  const organization = {id: crypto.randomUUID(), name, signInMethods:session.hasEntra?['entra']:['password','otp'], initialStaffCount: 0, staff: [], docs: [], assignments: [], log: []};
  organizations.push(organization);
  event.currentTarget.reset();
  $('organizationDialog').close();
  switchOrganization(organization, 'Created ' + name + '.');
};
$('backToDocuments').onclick = () => {
  const previousDocument = openDocument;
  openDocument = '';
  renderDocuments();
  const title = Array.from($('documentList').querySelectorAll('.card-title')).find((link) => link.dataset.document === previousDocument);
  (title || $('lifecycle')).focus();
};
$('lifecycle').onchange = renderDocuments;
$('versionHistory').onchange = (event) => {
  openDocument = event.target.value;
  resetStaffFilters();
  renderDocuments();
};
$('archiveItem').onclick = () => {
  const document = doc(openDocument);
  if (!document) return;
  if (!document.archived) {
    document.archived = Date.now();
    save('Archived ' + document.title + ' · Version ' + document.version + '.');
    return;
  }
  if (activeDocuments().some((item) => family(item) === family(document))) return;
  delete document.archived;
  const assigned = new Set(data.assignments.filter((item) => item.doc === document.id).map((item) => item.staff));
  data.staff.filter((person) => !assigned.has(person.id)).forEach((person) => assign(person, document));
  save('Restored ' + document.title + ' · Version ' + document.version + '.');
};
$('staffSearch').oninput = $('statusFilter').onchange = () => {
  staffPage = 0;
  renderStaffRows();
};
$('previousPage').onclick = () => { staffPage -= 1; renderStaffRows(); };
$('nextPage').onclick = () => { staffPage += 1; renderStaffRows(); };
$('rosterSearch').oninput = () => { rosterPage = 0; renderRoster(); };
$('rosterPrevious').onclick = () => { rosterPage -= 1; renderRoster(); };
$('rosterNext').onclick = () => { rosterPage += 1; renderRoster(); };

$('importStaff').onclick = () => {
  $('importMethod').replaceChildren(...loginPolicy(data).map(m=>new Option(loginNames[m],m)));
  $('importOrganization').textContent = 'Importing into ' + data.name + '.';
  $('importStatus').textContent = '';
  $('importDialog').showModal();
};
$('importForm').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const organization = data;
  const button = form.querySelector('[type=submit]');
  const close = form.querySelector('[data-close]');
  const file = new FormData(form).get('staffFile');
  button.disabled = close.disabled = true;
  $('importStatus').textContent = 'Reading the staff file…';
  try {
    const entries = await readStaffFile(file);
    const knownEmails = new Set(organization.staff.map((person) => person.email).filter(Boolean));
    const additions = [];
    for (const entry of entries) {
      if (knownEmails.has(entry.email)) continue;
      knownEmails.add(entry.email);
      additions.push({...entry,signIn:$('importMethod').value,entraVerified:false,id:crypto.randomUUID()});
    }
    organization.staff.push(...additions);
    for (const person of additions) {
      activeDocuments(organization).forEach((document) => assign(person, document, organization));
    }
    currentStaff ||= organization.staff[0]?.id || '';
    form.reset();
    $('importDialog').close();
    save('Imported ' + additions.length + ' staff into ' + organization.name + '. Skipped ' + (entries.length - additions.length) + ' duplicate email(s).');
  } catch (error) {
    $('importStatus').textContent = error.message || 'The staff file could not be imported.';
  } finally {
    button.disabled = close.disabled = false;
  }
};
$('importDialog').addEventListener('cancel', (event) => {
  if ($('importForm').querySelector('[type=submit]').disabled) event.preventDefault();
});

async function refreshMail(send = false) {
  const org = data.id;
  if (!org || !grants().includes('notify')) return;
  $('remind').disabled = true;
  $('mailResult').textContent = send ? 'Checking due emails…' : 'Loading…';
  try {
    await saveQueue;
    if (saveFailed) throw Error('Reload before checking notifications.');
    const result = await (await api('/organizations/'+org+'/notifications',{method:send?'POST':'GET'})).json();
    if (data.id !== org) return;
    $('mailHealth').textContent=result.checked?'Last scheduler check · '+timestamp(result.checked)+(Date.now()-result.checked>900000?' · Check delayed':''):'Waiting for scheduler check';
    $('deliveryLog').replaceChildren(...result.log.map(entry => {
      const li = node('li',entry.message);
      li.append(node('small',timestamp(entry.at)));
      return li;
    }));
    $('mailResult').textContent = result.busy ? 'Check in progress. Refresh the log shortly.' :
      send ? 'Accepted: '+result.accepted+' · Failed: '+result.failed : result.log.length ? 'Recent email attempts' : 'No email attempts recorded yet.';
  } catch (error) { if (org === data.id) $('mailResult').textContent = error.message; }
  finally { if (org === data.id) $('remind').disabled = false; }
}
$('remind').onclick = () => refreshMail(true);
$('refreshMail').onclick = () => refreshMail();

async function readOrWritePdf(id, file, organizationId = data.id) {
  const path = '/organizations/' + organizationId + '/files/' + id;
  if (file) {
    await api(path, {method: 'PUT', body: file, contentType: 'application/octet-stream'});
    return;
  }
  return (await api(path)).blob();
}

const pdfModule = './vendor/pdf.mjs';
async function loadPdf(file) {
  const pdfjs = await import(pdfModule);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', location.href).href;
  return pdfjs.getDocument({data: await file.arrayBuffer(), disableFontFace: false, isEvalSupported: false}).promise;
}

function updatePublishFields() {
  const fields = $('uploadForm').elements;
  const text = fields.kind.value === 'statement';
  $('statementField').hidden = !text;
  $('fileField').hidden = text;
  $('attachmentHelp').hidden = text;
  $('scrollField').hidden = !text && !fields.attachment.files[0]?.name.toLowerCase().endsWith('.pdf');
  fields.statement.required = text;
  fields.attachment.required = !text;
}

function openPublisher(previous) {
  versionSource = previous;
  const form = $('uploadForm');
  form.reset();
  $('uploadStatus').textContent = '';
  $('publishTitle').textContent = previous ? 'Publish new version' : 'New acknowledgment';
  $('publishScope').textContent = previous
    ? 'Publishing assigns the new version to current staff and archives the active version. Earlier acknowledgment records stay available in version history.'
    : 'Assign this item to current and future staff in ' + data.name + '.';
  if (previous) {
    form.elements.title.value = previous.title;
    form.elements.version.value = '';
    form.elements.kind.value = previous.kind === 'statement' ? 'statement' : 'file';
    form.elements.statement.value = previous.statement || '';
    form.elements.scroll.checked = previous.scroll;
  }
  updatePublishFields();
  configureAudience(previous);
  $('upload').showModal();
}

$('publish').onclick = () => openPublisher();
$('newVersion').onclick = () => openPublisher(doc(openDocument));
$('uploadForm').elements.kind.onchange = updatePublishFields;
$('uploadForm').elements.attachment.onchange = updatePublishFields;
$('upload').addEventListener('cancel', (event) => {
  if ($('uploadForm').querySelector('[type=submit]').disabled) event.preventDefault();
});

$('uploadForm').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('[type=submit]');
  const close = form.querySelector('[data-close]');
  const fields = new FormData(form);
  const organization = data;
  const previous = versionSource;
  const file = fields.get('attachment');
  const title = fields.get('title').trim();
  const version = fields.get('version').trim();
  const statement = fields.get('statement').trim();
  const isStatement = fields.get('kind') === 'statement';
  if (!title || !version || (isStatement ? !statement : !file.size)) {
    $('uploadStatus').textContent = 'Enter a title, a version, and the statement or file staff should review.';
    return;
  }
  const id = crypto.randomUUID();
  const level=+$('level').value, department=$('audience').value, managerDay=+$('managerDay').value, officerDay=+$('officerDay').value;
  if(!managerDay||managerDay>=officerDay||level>=3&&!$('question').value.trim()){
    $('uploadStatus').textContent='Check the assessment and put the officer day after the manager day.';return;
  }
  const series = previous ? family(previous) : id;
  if (organization.docs.some((item) => family(item) === series && item.version.toLowerCase() === version.toLowerCase())) {
    $('uploadStatus').textContent = 'That version already exists for this item.';
    return;
  }
  button.disabled = close.disabled = true;
  $('uploadStatus').textContent = 'Publishing…';
  try {
    const extension = file.name.toLowerCase().split('.').pop();
    const isPdf = !isStatement && extension === 'pdf';
    if (!isStatement) {
      const extensions = ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'txt', 'rtf', 'odt', 'ods', 'odp', 'csv'];
      if (!extensions.includes(extension)) throw new Error('Choose a supported PDF, Office, OpenDocument, RTF, text, or CSV file.');
      if (file.size > 25 * 1024 * 1024) throw new Error('Choose a file no larger than 25 MB.');
      if (isPdf) {
        if (!(await file.slice(0, 1024).text()).includes('%PDF-')) throw new Error('Choose a valid PDF.');
        const opened = await loadPdf(file);
        await opened.destroy();
      }
      await readOrWritePdf(id, file, organization.id);
    }
    const document = {
      id, series, title, version,level,department,managerDay,officerDay,
      ...(level>=3?{question:$('question').value.trim(),answer:$('answer').value}:{}),
      kind: isStatement ? 'statement' : isPdf ? 'pdf' : 'attachment',
      scroll: (isStatement || isPdf) && fields.has('scroll'),
      ...(isStatement ? {statement} : {filename: file.name})
    };
    activeDocuments(organization).filter((item) => family(item) === series).forEach((item) => { item.archived = Date.now(); });
    organization.docs.push(document);
    organization.staff.forEach((person) => assign(person, document, organization));
    form.reset();
    $('upload').close();
    if (previous) {
      openDocument = document.id;
      resetStaffFilters();
    } else {
      $('lifecycle').value = 'active';
    }
    save('Published ' + title + ' to ' + organization.staff.filter(p=>matches(p,document)).length + ' staff members in ' + organization.name + '.');
    $('uploadStatus').textContent = '';
  } catch (error) {
    $('uploadStatus').textContent = error.message || 'Could not open or save the file.';
  } finally { button.disabled = close.disabled = false; }
};

async function openReader(item) {
  const generation = ++readerGeneration;
  const document = doc(item.doc);
  active = item;
  $('choice').value='';$('declare').checked=false;$('reasonType').selectedIndex=0;
  $('reauth').onclick=()=>{location.href=session.provider!=='entra'?'/signin.html?verify=1&org='+encodeURIComponent(session.org)+'&method='+session.provider:'/auth/login?verify=1&tenant='+encodeURIComponent(session.identity?.tenantId||session.tenantId||'');};
  editingAgreement = false;
  ready = false;
  reached = false;
  const pages = $('pages');
  $('docTitle').textContent = document.title;
  $('docVersion').textContent = 'Version ' + document.version + (document.archived ? ' · Archived' : '');
  pages.replaceChildren();
  $('reader').showModal();
  $('declineForm').hidden = true;
  $('declineForm').reset();
  $('declineError').textContent = '';
  $('decline').hidden = true;
  $('editAgreement').hidden = true;
  $('cancelAgreementEdit').hidden = true;
  $('accept').hidden = false;
  $('agree').hidden = false;
  $('accept').disabled = true;
  $('agree').disabled = true;
  $('progress').textContent = 'Loading document…';
  pages.focus();
  let pdf;
  try {
    if (document.kind === 'statement') {
      const page = node('article', '', 'page');
      page.append(node('p', document.statement, 'statement-text'));
      pages.append(page);
    } else if (document.kind === 'attachment') {
      const file = await readOrWritePdf(document.id);
      if (generation !== readerGeneration || !$('reader').open) return;
      if (!file) throw new Error('Missing attachment');
      const page = node('article', '', 'page');
      page.append(node('p', 'Download the attachment to review it in the appropriate app.'));
      const link = node('a', 'Download ' + document.filename, 'attachment-download');
      if (readerFileUrl) URL.revokeObjectURL(readerFileUrl);
      readerFileUrl = URL.createObjectURL(file);
      link.href = readerFileUrl;
      link.download = document.filename;
      link.onclick = () => { reached = true; checkEnd(); };
      page.append(link);
      pages.append(page);
    } else if (document.id === 'policy') {
      sample.forEach(([title, ...body]) => {
        const page = node('article', '', 'page');
        page.append(node('h3', title), ...body.map((paragraph) => node('p', paragraph)));
        pages.append(page);
      });
    } else {
      const file = await readOrWritePdf(document.id);
      if (!file) throw new Error('Missing PDF');
      pdf = await loadPdf(file);
      for (let number = 1; number <= pdf.numPages; number += 1) {
        if (generation !== readerGeneration || !$('reader').open) return;
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({scale: 1000 / page.getViewport({scale: 1}).width});
        const canvas = node('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute('aria-label', 'Page ' + number + ' of ' + pdf.numPages);
        await page.render({canvas, viewport}).promise;
        if (generation !== readerGeneration || !$('reader').open) return;
        pages.append(canvas);
      }
    }
    if (generation === readerGeneration && $('reader').open) {
      pages.scrollTop = 0;
      ready = true;
      checkEnd();
    }
  } catch {
    if (generation === readerGeneration) $('progress').textContent = 'This document could not be loaded.';
  } finally { if (pdf) await pdf.destroy(); }
}

function checkEnd() {
  if (!active || !ready) return;
  const pages = $('pages');
  const document = doc(active.doc);
  const attachment = document.kind === 'attachment';
  if (!attachment) reached ||= pages.scrollHeight - pages.clientHeight - pages.scrollTop <= 4;
  const locked = (document.scroll || attachment) && !reached;
  const acknowledgment = acknowledgmentTime(active);
  const decision = decisionTime(active);
  const declining = !$('declineForm').hidden;
  const canChoose = document.level!==1 && !document.archived && !responding && (!decision || editingAgreement);
  $('editAgreement').hidden = !decision || Boolean(document.archived) || editingAgreement;
  $('cancelAgreementEdit').hidden = !editingAgreement || declining;
  $('accept').hidden = Boolean(acknowledgment || document.archived);
  $('agree').hidden = !canChoose || Boolean(agreementTime(active)) || declining;
  $('decline').hidden = !canChoose || declining;
  $('decline').textContent = active.declinedAt ? 'Edit decline reason' : 'Decline';
  $('accept').disabled = Boolean(acknowledgment || document.archived || locked || declining || responding);
  $('agree').disabled = !canChoose || Boolean(agreementTime(active)) || locked || declining;
  const messages = [];
  if (acknowledgment) messages.push('Acknowledged on ' + timestamp(acknowledgment) + '.');
  if (decision) messages.push(response(active) + ' on ' + timestamp(decision) + '.');
  if (active.declinedAt && !document.archived) messages.push('Agreement reminders are still active.');
  if (document.archived) messages.push('This version is archived.');
  else if ((!acknowledgment || canChoose) && locked) {
    messages.push(attachment ? 'Download the attachment before acknowledging or agreeing.' : 'Scroll to the end before acknowledging or agreeing.');
  } else if (!acknowledgment && !decision) {
    messages.push('Acknowledge that you reviewed this item, then choose whether to agree or decline.');
  }
  $('accept').textContent=document.level===1?'Confirm receipt':'Acknowledge';
  $('agree').textContent=document.level>=2?'I have read and understood':'I agree';
  $('decline').textContent='Raise an issue';
  $('verification').hidden=!(document.level>=3&&canChoose&&!declining);
  $('challenge').textContent=document.question||'';
  $('enhanced').hidden=document.level!==4;
  const fresh=Number(session.fresh||0)>Date.now()-300000;
  $('reauth').hidden=fresh;
  if(document.level>=2&&!acknowledgment)$('agree').disabled=true;
  if(document.level>=3&&!$('choice').value||document.level===4&&(!fresh||!$('declare').checked))$('agree').disabled=true;
  if(document.level===1&&!locked&&!acknowledgment&&!document.archived)messages.splice(0,messages.length,'Confirm receipt only.');
  $('progress').textContent = [levels[document.level||0],...messages].join(' · ');
}

$('choice').onchange=$('declare').onchange=checkEnd;
$('pages').addEventListener('scroll', checkEnd);
window.addEventListener('resize', checkEnd);
async function submitResponse(action, reason) {
  if (!active || !ready || responding || !membership().staffId) return false;
  const organization = data;
  const item = active;
  let failure;
  responding = true;
  checkEnd();
  try {
    await saveQueue;
    const result = await (await api('/organizations/' + organization.id + '/responses/' + item.doc, {
      method: 'POST', body: JSON.stringify({action, reason,answer:$('choice').value,declared:$('declare').checked})
    })).json();
    session.revision = result.revision;
    const index = organization.assignments.indexOf(item);
    if (index >= 0) organization.assignments[index] = result.record;
    if (active === item) active = result.record;
    render();
    return true;
  } catch (error) {
    failure = error.message;
    $('notice').textContent = error.message;
    return false;
  } finally {
    responding = false;
    checkEnd();
    if (failure && active === item) $('progress').textContent = failure;
  }
}

$('accept').onclick = async () => {
  if ($('accept').disabled) return;
  if (await submitResponse('acknowledge')) $('notice').textContent = 'Acknowledgment recorded.';
};

$('editAgreement').onclick = () => {
  if (!active || !ready || $('editAgreement').hidden) return;
  editingAgreement = true;
  checkEnd();
  ($('agree').disabled || $('agree').hidden ? $('decline') : $('agree')).focus();
};
$('cancelAgreementEdit').onclick = () => {
  editingAgreement = false;
  checkEnd();
  $('editAgreement').focus();
};
$('agree').onclick = async () => {
  if ($('agree').disabled) return;
  if (await submitResponse('agree')) {
    editingAgreement = false;
    $('notice').textContent = 'Agreement recorded.';
    checkEnd();
  }
};
$('decline').onclick = () => {
  if (!active || !ready || $('decline').hidden) return;
  $('declineForm').hidden = false;
  $('reasonType').selectedIndex=0;
  $('declineReason').value = active.declineReason || '';
  checkEnd();
  $('declineReason').focus();
};
$('cancelDecline').onclick = () => {
  $('declineForm').hidden = true;
  $('declineForm').reset();
  $('declineError').textContent = '';
  checkEnd();
  $('decline').focus();
};
$('declineForm').onsubmit = async (event) => {
  event.preventDefault();
  if (!active || !ready || (decisionTime(active) && !editingAgreement) || $('declineForm').hidden) return;
  const document = doc(active.doc);
  if (document.archived) return;
  const reason = $('declineReason').value.trim()?($('reasonType').selectedIndex?$('reasonType').value+' · ':'')+$('declineReason').value.trim():'';
  if (!reason) {
    $('declineError').textContent = 'Enter a reason for declining.';
    $('declineReason').focus();
    return;
  }
  if (active.declinedAt && active.declineReason === reason) {
    $('cancelDecline').click();
    return;
  }
  if (!await submitResponse('decline', reason)) return;
  editingAgreement = false;
  $('declineForm').hidden = true;
  $('declineForm').reset();
  $('declineError').textContent = '';
  $('outreachNotice').textContent = 'An outreach notice was added to your organization’s notification log.';
  $('notice').textContent = 'Decline recorded.';
  checkEnd();
  $('editAgreement').focus();
  $('declineNotice').showModal();
};
$('reader').addEventListener('close', () => {
  if ($('reader').open) return;
  if (readerFileUrl) URL.revokeObjectURL(readerFileUrl);
  readerFileUrl = undefined;
  readerGeneration += 1;
  active = null;
});
document.querySelectorAll('[data-close]').forEach((button) => {
  button.onclick = () => $(button.dataset.close).close();
});
loadOrganizationSettings();
view();

if(session.owner&&(!data.id||routeParams.has('manage')||location.hash==='#organizations'))showAdminSection('adminOrganizations');
