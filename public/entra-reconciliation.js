import {isValidEmail, parseCsv} from './staff-import.js';

export const isDirectoryId = (value) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export async function readEntraMembers(file) {
  if (!file?.size || !file.name.toLowerCase().endsWith('.csv')) throw new Error('Choose an Entra group members CSV.');
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a CSV no larger than 10 MB.');
  const rows = parseCsv(await file.text()).filter((row) => row.some((cell) => cell.trim()));
  if (/^version:\s*[\d.]+$/i.test(rows[0]?.[0]?.trim() || '')) rows.shift();
  const headers = rows.shift()?.map((value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '')) || [];
  const column = (...names) => names.map((name) => headers.indexOf(name)).find((index) => index >= 0);
  const id = column('objectid', 'id', 'memberobjectid', 'objectidmicrosoftentra', 'userid');
  const name = column('displayname', 'name', 'membername');
  const email = column('mail', 'email', 'emailaddress', 'workemail');
  const upn = column('userprincipalname', 'upn', 'memberupn');
  const type = column('objecttype', 'membertype', 'type', 'odatatype');
  if (id === undefined || name === undefined || (email === undefined && upn === undefined)) {
    throw new Error('The CSV needs Object ID, Display name, and Email or User principal name columns.');
  }
  const people = [];
  rows.forEach((row, index) => {
    const read = (key) => row[key]?.trim() || '';
    const category = read(type).toLowerCase();
    if (category && !['user', 'member', 'guest', '#microsoft.graph.user', 'microsoft.graph.user'].includes(category)) return;
    const member = {
      objectId: read(id).toLowerCase(),
      name: read(name),
      email: (read(email) || read(upn)).toLowerCase()
    };
    if (!isDirectoryId(member.objectId) || !member.name || !isValidEmail(member.email)) {
      throw new Error('Check the object ID, name and email in data row ' + (index + 1) + '.');
    }
    people.push(member);
  });
  if (!people.length) throw new Error('The CSV contains no usable staff accounts.');
  return people;
}

export function reconcileEntraMembers(organization, members) {
  const {tenantId} = organization.entraSettings;
  const byObject = new Map();
  const byEmail = new Map();
  const names = new Set();
  for (const person of organization.staff) {
    if (person.entra?.tenantId === tenantId) byObject.set(person.entra.objectId, person);
    if (person.email) byEmail.set(person.email.toLowerCase(), person);
    names.add(person.name.trim().toLowerCase());
  }
  const seenIds = new Set();
  const seenEmails = new Set();
  const duplicateIds = new Set();
  const duplicateEmails = new Set();
  for (const member of members) {
    if (seenIds.has(member.objectId)) duplicateIds.add(member.objectId);
    if (seenEmails.has(member.email)) duplicateEmails.add(member.email);
    seenIds.add(member.objectId);
    seenEmails.add(member.email);
  }
  return members.map((member) => {
    const matchedId = byObject.get(member.objectId);
    const matchedEmail = byEmail.get(member.email);
    let issue = '';
    if(matchedEmail?.signIn&&matchedEmail.signIn!=='entra')issue='Existing local sign-in. Change the staff profile explicitly before linking.';
    else if (duplicateIds.has(member.objectId) || duplicateEmails.has(member.email)) issue = 'Duplicate object ID or email in CSV';
    else if (matchedId && matchedEmail && matchedId !== matchedEmail) issue = 'Email belongs to another staff record';
    else if (!matchedId && matchedEmail?.entra) issue = 'Email is linked to a different Entra identity';
    else if (!matchedId && !matchedEmail && names.has(member.name.toLowerCase())) issue = 'Name matches an existing record with a different or missing email';
    const person = matchedId || matchedEmail;
    const action = issue ? 'review' : matchedId ? 'update' : matchedEmail ? 'link' : 'add';
    return {member, person, action, issue};
  });
}
