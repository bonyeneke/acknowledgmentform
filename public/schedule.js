// Lagos is UTC+1 year-round. Calendar reminders start at 07:00 UTC.
const hour = 3600000;
const day = 24 * hour;
const lagosDate = at => Math.floor((at + hour) / day);
export function outstanding(item, doc) {
  if (!doc || doc.archived) return false;
  const acknowledged = item.acknowledgedAt || (doc.confirmation !== 'agree' && item.done);
  const agreed = item.agreedAt || (doc.confirmation === 'agree' && item.done);
  return Boolean(item.declinedAt || !acknowledged || !agreed);
}
export function due(now, last, settings = {}, manual = false) {
  const interval = settings.interval || 1;
  if (settings.unit === 'hours') return !last || now - last >= interval * hour;
  if (!manual && now < lagosDate(now) * day + 7 * hour) return false;
  return !last || lagosDate(now) - lagosDate(last) >= interval;
}
