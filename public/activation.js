export const defaults={auto:false,remind:true,escalate:true,expiry:7,rate:10};
const day=86400000;
export function rosterAction(enabled,row,self=false){
 if(self||row?.self)return 'You';
 if(!row)return 'Checking status…';
 if(row.unavailable)return 'Status unavailable';
 if(!enabled)return row?.pendingInvitation?'Send invitation':'Enable account';
 if(row?.first)return 'Active ✓';
 if(row?.queued&&!row.failed)return 'Queued';
 if(row?.failed)return 'Retry invitation';
 return row?.sent?'Resend invitation':'Send invitation';
}
export function stage(r,now=Date.now()){
 if(r.first)return 'Activated';
 if(r.failed)return 'Failed';
 if(r.queued)return 'Queued';
 if(!r.sent)return 'Not invited';
 if(now-r.sent>=10*day)return 'Outstanding';
 return r.clicked?'Link opened':'Sent';
}
export function next(r,settings,now){
 if(r.first||r.failed||r.retry>now)return;
 if(r.queued)return r.retryJob||'Invitation';
 if(!r.sent)return;
 const elapsed=(now-r.sent)/day;
 if(settings.remind&&elapsed>=1&&(!r.lastSent||now-r.lastSent>=day)){
  if(elapsed>=3&&!r.day3)return 'day3';
  if(!r.day1&&!r.day3)return 'day1';
 }
 if(settings.escalate&&elapsed>=5&&!r.manager)return 'manager';
 if(settings.escalate&&elapsed>=7&&!r.officer)return 'officer';
}
export function accepted(r,job,now,expiry){
 delete r.queued;delete r.retryJob;
 if(job==='manager'||job==='officer'){r[job]=now;return}
 if(job!=='Invitation'){r[job]=now;r.reminders=(r.reminders||0)+1}
 r.sent||=now;r.lastSent=now;r.expires=now+expiry*day;
 delete r.queued;
}
export function queue(r,now){
 if(r.first||r.queued&&!r.failed)return false;
 Object.assign(r,{queued:now,failed:false,retry:0,attempts:0});
 return true;
}
export function recordLogin(r,now){
 r.first=r.first?Math.min(now,r.first):now;
 r.last=Math.max(now,r.last||0);
 delete r.queued;delete r.failed;delete r.links;delete r.blocked;delete r.retryJob;delete r.retry;
}
