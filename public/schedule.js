// Lagos is UTC+1 year-round. Calendar reminders start at 07:00 UTC.
const hour = 3600000;
const day = 24 * hour;
const lagosDate = at => Math.floor((at + hour) / day);
export function outstanding(item, doc) {
  if (!doc || doc.archived) return false;
  const acknowledged = item.acknowledgedAt || (doc.confirmation !== 'agree' && item.done);
  const agreed = item.agreedAt || (doc.confirmation === 'agree' && item.done);
  if(doc.level===1)return !acknowledged;
  return Boolean(item.declinedAt || !acknowledged || !agreed);
}
export function due(now, last, settings = {}, manual = false) {
  if(skipDay(now,settings))return false;
  const interval = settings.interval || 1;
  if (settings.unit === 'hours') return !last || now - last >= interval * hour;
  if (!manual && now < lagosDate(now) * day + 7 * hour) return false;
  return !last || lagosDate(now) - lagosDate(last) >= interval;
}

export const levels=['Legacy agreement','Basic · Receipt','Standard · Read and understand','Verified · Assessment','Enhanced · Declaration and sign-in'];
export const matches=(p,d)=>!d.department || d.department.toLowerCase()===p.department?.toLowerCase();
export const eligible=p=>p && !p.disabled && p.active!==false && p.entraVerified!==false;
export const age=(a,now)=>Math.floor((now-(a.assignedAt||a.due-7*86400000))/86400000);
export function escalation(org,p,now){
 const entries=[];
 if(skipDay(now,org.notificationSettings))return entries;
 for(const a of org.assignments){
  const d=org.docs.find(x=>x.id===a.doc),s=org.staff.find(x=>x.id===a.staff);
  if(!eligible(s)||!d?.level||!outstanding(a,d)||s.pauseUntil>=new Date(now+3600000).toISOString().slice(0,10))continue;
  const days=age(a,now);
  for(const [role,id,limit] of [['Line manager',s.manager,d.managerDay||5],['Compliance officer',s.officer,d.officerDay||10]]){
   if(id!==p.id||days<limit||s===p||role==='Compliance officer'&&!p.roles?.includes('compliance'))continue;
   entries.push({key:[role,p.id,s.id,d.id].join('/'),title:role+' · '+s.name+' · '+d.title,version:d.version,deadline:a.due});
  }
 }
 return entries;
}

export function skipDay(now,settings={}){
 const date=new Date(now+3600000);
 return !!(settings.weekdays&&[0,6].includes(date.getUTCDay())||settings.holidays?.includes(date.toISOString().slice(0,10)));
}
