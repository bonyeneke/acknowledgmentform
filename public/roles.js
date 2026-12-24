export const accessRoles = Object.freeze({
  staff:'Staff', partner:'Partner', reports:'Reports Viewer',
  coordinator:'Notification Coordinator', it:'IT Administrator', admin:'Organization Administrator'
});
export const personal = role => role === 'staff' || role === 'partner';
export const landing = role => ({reports:'adminReports', coordinator:'adminNotifications', it:'adminAccess'})[role] || 'adminOverview';
export const canVisit = (role, section) => {
  if (section === 'adminAccess') return role === 'it';
  if (role === 'owner') return true;
  if (role === 'admin') return section !== 'adminOrganizations';
  return ['reports','coordinator'].includes(role) && section === landing(role);
};
