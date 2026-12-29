import {hash,pdf,csv,workbook,zip,bytes} from './formats.js';
import {levels} from './schedule.js';
export const iso=t=>t?new Date(t).toISOString():'';
export function snapshot(o,id){
 const p=o.staff.find(x=>x.id===id)||{},contact=k=>o.staff.find(x=>x.id===p[k])?.name||'';
 return {name:p.name,email:p.email,department:p.department||'Unassigned',manager:contact('manager'),officer:contact('officer')};
}
export function select(o,f={},scope={}){
 const out=[];
 for(const a of o.assignments){
  const d=o.docs.find(x=>x.id===a.doc),p=a.snapshot||snapshot(o,a.staff);
  if(!d||[scope,f].some(s=>s.doc&&s.doc!==a.doc||s.department&&s.department!==p.department)||f.staff&&f.staff!==a.staff)continue;
  const date=iso(a.assignedAt).slice(0,10);
  if(f.from&&date<f.from||f.to&&(!date||date>f.to))continue;
  const ack=a.acknowledgedAt||(d.confirmation!=='agree'&&a.done),agreement=a.agreedAt||(d.confirmation==='agree'&&a.done);
  const status=a.declinedAt?'Exception':ack&&(d.level===1||agreement)?'Complete':a.due<Date.now()?'Overdue':'Pending';
  if(f.status&&status!==f.status)continue;
  out.push({a,d,p,status,ack,agreement});
 }
 return out;
}
export async function reference(o,row){
 const {a,d,ack,agreement}=row;
 return 'ACK-'+(await hash(JSON.stringify([o.id,a.staff,d.id,d.version,ack,agreement,a.sourceHash]))).slice(0,24).toUpperCase()
}
export async function summary(o,rows){
 return Promise.all(rows.map(async r=>({staff:r.a.staff,name:r.p.name,department:r.p.department,doc:r.d.id,title:r.d.title,version:r.d.version,status:r.status,assigned:iso(r.a.assignedAt),ref:r.status==='Complete'?await reference(o,r):'',historical:!!r.a.snapshot,statement:r.d.kind==='statement'?r.d.statement:undefined,fingerprint:r.a.sourceHash,completed:iso(Math.max(r.ack||0,r.agreement||0))})));
}
export async function build(o,rows,f,ctx){
 const {mark,read,trail=[],mail=[],activation={}}=ctx;
 const files={},sources=[],warnings=[],certs={},table={
  Distribution:[['Employee ID','Employee','Email','Department','Manager','Officer','Policy','Version','Assigned UTC','Due UTC','Profile source','Document ID']],
  Responses:[['Employee','Policy','Version','Status','Receipt UTC','Agreement UTC','Requirement','Certificate','Employee ID','Document ID']],
  Assessments:[['Employee','Policy','Version','Passed','Declaration','Reauthenticated UTC','Recorded UTC']],
  Exceptions:[['Employee','Policy','Version','Raised UTC','Details','Review status','Reviewer','Review note','Review UTC']],
  Activation:[['Employee','First invitation','Latest invitation','First open','Last open','First login','Last login','Reminders','Provider','Account at response']],
  SignIns:[['Employee','Sign-in UTC','Method','Authenticator verified']],
  Notifications:[['Time UTC','Employee ID','Document ID','Delivery event']],
  History:[['Employee','Policy','Version','Previous response','Time UTC','Details']],
  Audit:[['Time UTC','Actor','Action','Change','Previous hash','Entry hash']]
 };
 const missing='Not recorded',sets=new Set(),groups=new Map(),versions=[],reviews=[],actions=[],counts={Complete:0,Pending:0,Overdue:0,Exception:0};
 let size=0;
 for(const d of new Set(rows.map(r=>r.d))){
  const data=d.kind==='statement'?bytes(d.statement):await read(d);
  const digest=data?await hash(data):'';
  const name=(d.filename||'statement.txt').replace(/[^a-zA-Z0-9._-]/g,'_');
  const path='02-Originals/'+d.id+'-'+name;
  if(!data)warnings.push('Original unavailable for '+d.title+' v'+d.version);
  if(data&&f.originals){size+=data.length;if(size>120*1024*1024)throw Error('Select fewer originals.');files[path]=data}
  sources.push({document:d.id,title:d.title,version:d.version,sha256:digest,filename:d.filename,exported:!!files[path]});
  versions.push('#'+d.title+' / '+d.version,'Document '+d.id+' / '+(d.archived?'Archived '+iso(d.archived):'Active'),'SHA-256 '+(digest||missing));
 }
 for(const {a,d,p,status,ack,agreement} of rows){
  const row={a,d,p,status,ack,agreement},id=status==='Complete'?await reference(o,row):'';
  const req=levels[d.level||0].replace(' · ',' / '),digest=sources.find(x=>x.document===d.id).sha256;
  if(a.sourceHash&&a.sourceHash!==digest)throw Error('Source integrity mismatch. Check storage before exporting.');
  counts[status]++;
  const group=groups.get(p.department)||[0,0];group[1]++;if(id)group[0]++;groups.set(p.department,group);
  table.Distribution.push([a.staff,p.name,p.email,p.department,p.manager,p.officer,d.title,d.version,iso(a.assignedAt),iso(a.due),a.snapshot?'At assignment':'Current only',d.id]);
  table.Responses.push([p.name,d.title,d.version,status,iso(ack),iso(agreement),req,id,a.staff,d.id]);
  if(d.level>=3)table.Assessments.push([p.name,d.title,d.version,a.verification?.passed?'Yes':missing,a.verification?.declared?'Yes':missing,iso(a.verification?.fresh),iso(a.verification?.at)]);
  if(!sets.has(a.staff)){
   sets.add(a.staff);const r=activation[a.staff]||{};
   for(const e of r.history||[])table.SignIns.push([p.name,iso(e.at),e.provider,e.mfa?'Yes':'No']);
   table.Activation.push([p.name,iso(r.sent),iso(r.lastSent),iso(r.clicked),iso(r.lastClick),iso(r.first),iso(r.last),r.reminders??'',a.provider||missing,a.account||missing]);
  }
  for(const h of a.agreementHistory||[])table.History.push([p.name,d.title,d.version,h.response,iso(h.at),f.details?h.reason:'Restricted']);
  for(const t of [...(a.agreementHistory||[]).filter(x=>x.response==='Declined'),...(a.declinedAt?[{at:a.declinedAt,reason:a.declineReason}]:[])]){
   const r=a.reviews?.find(x=>x.at===t.at)|| (a.review?.at===t.at?a.review:null);
   table.Exceptions.push([p.name,d.title,d.version,iso(t.at),f.details?t.reason:'Restricted',r?'Reviewed':'No review recorded',r?.by,f.details?r?.note:'Restricted',iso(r?.time)]);
   reviews.push('#'+p.name+' / '+d.title+' v'+d.version,iso(t.at)+' / '+(r?'Reviewed '+iso(r.time):'No review recorded'),f.details?(r?.note||t.reason):'Details withheld');
  }
  if(!id)actions.push('#'+p.name+' / '+status,d.title+' v'+d.version+' / due '+iso(a.due),'Manager '+(p.manager||missing)+' / Officer '+(p.officer||missing));
  if(id&&f.certificates){
   certs[id]=pdf('Certificate of acknowledgement',o.name,[
    '#'+p.name,p.department+' / '+(a.snapshot?'At assignment':'Current profile only'),'', '#'+d.title,'Version '+d.version+' / '+req,
    'Assigned UTC   '+(iso(a.assignedAt)||missing),'Receipt UTC   '+iso(ack),
    d.level===1?'Receipt only. No agreement required.':'Agreement UTC   '+iso(agreement),
    'Authentication   '+(a.provider||missing)+(a.imported?' / imported record':''),
    'Assessment   '+(a.verification?.passed?'Passed':d.level>=3?missing:'Not required'),
    'Compliance declaration   '+(a.verification?.declared?'Recorded':'No declaration recorded'),
    '','#Document SHA-256',digest||missing,a.sourceHash?'Matched assignment fingerprint':'No historical fingerprint. Digest at export only.',
    '','This confirms the recorded response for this version.'],mark,id);
   files['07-Certificates/'+id+'.pdf']=certs[id];
  }
 }
 if(f.format==='certificate'){const result=Object.values(certs)[0];if(!result)throw Error('Certificate unavailable.');return result}
 for(const e of mail)for(const key of e.keys||[]){
  const [staff,doc]=key.split('/').slice(-2);
  if(rows.some(x=>x.a.staff===staff&&x.d.id===doc))table.Notifications.push([iso(e.at),staff,doc,e.delivery||e.message]);
 }
 for(const e of trail)table.Audit.push([iso(e.at),e.actor,e.action,e.change,e.prev,e.hash]);
 if(rows.some(x=>x.a.imported))warnings.push('Includes imported records. Original authentication cannot be verified.');
 if(rows.some(x=>!x.a.snapshot))warnings.push('Some employee profiles reflect current data only.');
 if(rows.some(x=>!x.a.sourceHash))warnings.push('Some file hashes are available only at export time.');
 if(!trail.length)warnings.push('Administrative history unavailable or restricted.');
 const notes=['Assignment cohort (UTC) '+(f.from||'Beginning')+' to '+(f.to||'present'),'Status at export. Date filters exclude missing assignment dates.',
 '#'+counts.Complete+' of '+rows.length+' complete / '+(100*counts.Complete/rows.length).toFixed(1)+'%',
 'Pending '+counts.Pending+' / Overdue '+counts.Overdue+' / Exceptions '+counts.Exception,'','#Department completion',
 ...Array.from(groups,([dept,[n,total]])=>dept+'   '+n+' / '+total+'   '+Math.round(n*100/total)+'%'),'','#Evidence limits',...warnings,
 'No approval workflow recorded. Reviews do not establish closure.',
 'Delivery events cover retained structured logs only. Empty cells mean unavailable.',
 'Activation reflects recorded account history. Gateway acceptance is not inbox delivery.'];
 const report=(title,lines)=>pdf(title,o.name,lines,mark);
 if(f.format==='pdf')return report('Executive summary',notes);
 if(f.format==='csv')return csv(table.Responses);
 if(f.format==='xlsx')return workbook(table);
 files['01-Executive-summary.pdf']=report('Executive summary',notes);
 files['03-Document-versions.pdf']=report('Versions in scope',versions);
 files['04-Approval-history.pdf']=report('Approval history',['No approval workflow records are available for these versions.','Publication alone does not establish approval.']);
 files['05-12-Registers.xlsx']=workbook(table);
 for(const [name,key] of Object.entries({'05-Distribution':'Distribution','06-Acknowledgements':'Responses','08-Reminders':'Notifications','09-Assessments':'Assessments','10-Exceptions':'Exceptions','12-Activation':'Activation'}))files['Registers/'+name+'.csv']=csv(table[key]);
 files['11-Exception-reviews.pdf']=report('Exception review history',reviews.length?reviews:['No recorded exceptions in scope.']);
 files['13-Administrative-events.csv']=csv(table.Audit);
 files['15-Outstanding-actions.pdf']=report('Outstanding actions',actions.length?actions:['No outstanding assignments in scope.']);
 const checks={};for(const [name,b] of Object.entries(files))checks[name]=await hash(b);
 files['14-Manifest.json']=JSON.stringify({organisation:o.name,generated:iso(Date.now()),mark,filters:f,sources,counts,warnings,sha256:checks},null,2);
 return zip(files);
}
