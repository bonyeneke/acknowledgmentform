export const accessRoles = {compliance:'Compliance Officer',staff:'Staff',partner:'Partner',reports:'Reports Viewer',coordinator:'Notification Coordinator',it:'IT Administrator',publisher:'Acknowledgment Administrator',admin:'Organization Administrator'};
export const permissions = {directory:'Manage staff, Entra links and invitations',reports:'View and export reports including decline reasons',publish:'Publish and archive documents, assign staff and view reports',notify:'Review delivery attempts and send due reminders'};
export const assigned = person => person?.roles ?? [person?.accessRole || 'staff'];
export const ordinary = person => assigned(person).every(role => ['staff','partner'].includes(role));
export const catalog = org => ({...accessRoles,...Object.fromEntries((org.customRoles||[]).map(r=>[r.id,r.name]))});
export function rights(ids,org) {
  const built = {compliance:['reports'],it:['directory'],reports:['reports'],coordinator:['notify'],publisher:['publish','notify'],admin:Object.keys(permissions),owner:Object.keys(permissions)};
  const values = new Set(ids.flatMap(id=>Object.hasOwn(built,id)?built[id]:org.customRoles?.find(r=>r.id===id)?.permissions||[]));
  if(values.has('publish')) values.add('reports');
  return [...values];
}
export function canVisit(role,section,grants) {
  if(section==='adminRoles'||section==='adminOrganizations') return role==='owner';
  if(section==='adminAccess') return !['owner','admin'].includes(role) && grants.includes('directory');
  if(['owner','admin'].includes(role)) return true;
  return grants.includes(({evidence:'evidence',invites:'directory',staffRoster:'directory',adminNotifications:'notify',centre:'reports',adminReports:'reports',adminItems:'publish',adminOverview:'publish'})[section]);
}
export const landing = grants => grants.includes('publish')?'adminOverview':grants.includes('directory')?'staffRoster':grants.includes('reports')?'adminReports':grants.includes('evidence')?'evidence':'adminNotifications';
