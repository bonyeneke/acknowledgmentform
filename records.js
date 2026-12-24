export const directoryId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const localId = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(value);
import {accessRoles,personal} from './public/roles.js';
const roles = new Set(Object.keys(accessRoles));
const validText = (value, limit) => typeof value === 'string' && Boolean(value.trim()) && value.length <= limit;
const validTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
export const needsFile = (document) => document.kind !== 'statement' && document.id !== 'policy';
export const fileKey = (organizationId, documentId) => 'files/' + organizationId + '/' + documentId;

export class BadRequest extends Error {}
function requireValue(condition, message) {
  if (!condition) throw new BadRequest(message);
}
const sameIdentity = (first, second) => Boolean(directoryId(first?.tenantId) && directoryId(first?.objectId) &&
  first.tenantId.toLowerCase() === second?.tenantId?.toLowerCase() &&
  first.objectId.toLowerCase() === second?.objectId?.toLowerCase());

export function accessFor(state, identity, ownerIdentity) {
  const owner = sameIdentity(identity, ownerIdentity);
  const memberships = Object.create(null);
  for (const organization of state.organizations) {
    if (organization.removed && !owner) continue;
    if (owner) {
      memberships[organization.id] = {role: 'owner'};
      continue;
    }
    if (organization.entraSettings?.tenantId?.toLowerCase() !== identity.tenantId) continue;
    const person = organization.staff.find((item) => item.entraVerified === true && sameIdentity(item.entra, identity));
    if (person) memberships[organization.id] = {role: roles.has(person.accessRole) ? person.accessRole : 'staff', staffId: person.id};
  }
  return {owner, memberships};
}

function viewDocument(document, canReadContent) {
  const {id, title, version, kind, series, archived, scroll, confirmation, statement, filename} = document;
  return {id, title, version, kind, series, archived, scroll, confirmation, ...(canReadContent ? {statement, filename} : {})};
}

export function projectState(state, access) {
  return state.organizations.flatMap((organization) => {
    const grant = access.memberships[organization.id];
    if (!grant) return [];
    if (grant.role === 'owner' || grant.role === 'admin') return [organization];
    if (grant.role === 'it' || grant.role === 'coordinator') {
      const base = {id:organization.id,name:organization.name,docs:[],assignments:[],log:[],staff:[]};
      if (grant.role === 'it') {
        base.staff = organization.staff.filter(p => personal(p.accessRole || 'staff')).map(
          ({id,name,email,accessRole,entra,entraVerified}) => ({id,name,email,accessRole,entra,entraVerified}));
      } else {
        const {interval,unit} = organization.notificationSettings || {interval:1,unit:'days'};
        base.notificationSettings = {interval,unit};
      }
      return [base];
    }
    const own = personal(grant.role);
    const assignments = organization.assignments.filter((item) => !own || item.staff === grant.staffId);
    const docs = new Set(assignments.map((item) => item.doc));
    return [{
      id: organization.id, name: organization.name, log: [],
      staff: organization.staff.filter((person) => !own || person.id === grant.staffId).map(({id, name, email}) => ({id, name, email})),
      docs: organization.docs.filter((document) => !own || docs.has(document.id)).map((document) => viewDocument(document, own)),
      assignments
    }];
  });
}

function unique(list, label, key) {
  const seen = new Set();
  for (const item of list) {
    const id = key(item);
    requireValue(!seen.has(id), 'Duplicate ' + label + '.');
    seen.add(id);
  }
}

export function validateOrganizations(organizations) {
  requireValue(Array.isArray(organizations) && organizations.length <= 1000, 'Invalid organization list.');
  for (const organization of organizations) {
    requireValue(organization && localId(organization.id) && validText(organization.name, 120) &&
      ['staff', 'docs', 'assignments', 'log'].every((field) => Array.isArray(organization[field])), 'Invalid organization record.');
    const entra = organization.entraSettings;
    if (entra) requireValue(directoryId(entra.tenantId) && directoryId(entra.groupId), 'Invalid Entra settings.');
    for (const person of organization.staff) {
      requireValue(person && localId(person.id) && validText(person.name, 200), 'Invalid staff record.');
      if (person.email) requireValue(typeof person.email === 'string' && person.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email), 'Invalid staff email.');
      if (person.accessRole) requireValue(roles.has(person.accessRole), 'Invalid staff role.');
      if (person.entra) requireValue(directoryId(person.entra.tenantId) && directoryId(person.entra.objectId), 'Invalid staff Entra identity.');
    }
    for (const document of organization.docs) {
      requireValue(document && localId(document.id) && validText(document.title, 100) && validText(document.version, 20) &&
        (!document.kind || ['statement', 'pdf', 'attachment'].includes(document.kind)), 'Invalid acknowledgment item.');
      if (document.kind === 'statement') requireValue(validText(document.statement, 20000), 'Invalid statement.');
    }
    unique(organization.staff, 'staff ID', (person) => person.id);
    unique(organization.docs, 'document ID', (document) => document.id);
    unique(organization.staff.filter((person) => person.entra), 'Entra staff identity',
      (person) => (person.entra.tenantId + '/' + person.entra.objectId).toLowerCase());
    unique(organization.staff.filter((person) => person.email), 'staff email', (person) => person.email.toLowerCase());
    const staffIds = new Set(organization.staff.map((person) => person.id));
    const documentIds = new Set(organization.docs.map((document) => document.id));
    const settings = organization.notificationSettings;
    if (settings) {
      requireValue(Number.isSafeInteger(settings.interval) && settings.interval >= 1 && ['hours', 'days'].includes(settings.unit), 'Invalid reminder settings.');
      if (settings.recipientIds !== undefined) requireValue(Array.isArray(settings.recipientIds) &&
        settings.recipientIds.every((id) => staffIds.has(id)), 'Decline recipients must belong to this organization.');
      if (settings.recipients !== undefined) requireValue(Array.isArray(settings.recipients) &&
        settings.recipients.every((value) => typeof value === 'string'), 'Invalid legacy recipient settings.');
    }
    requireValue(organization.log.every((entry) => entry && validTime(entry.at) && validText(entry.message, 10000)), 'Invalid notification record.');
    for (const item of organization.assignments) {
      requireValue(item && staffIds.has(item.staff) && documentIds.has(item.doc) && validTime(item.due), 'Assignment references missing staff, an item, or a due date.');
      for (const field of ['done', 'acknowledgedAt', 'agreedAt', 'declinedAt', 'reminded']) {
        if (item[field] !== undefined) requireValue(validTime(item[field]), 'Invalid response or reminder timestamp.');
      }
      if (item.declineReason !== undefined) requireValue(validText(item.declineReason, 1000), 'Invalid decline reason.');
      if (item.agreementHistory !== undefined) requireValue(Array.isArray(item.agreementHistory) && item.agreementHistory.every((entry) =>
        entry && validTime(entry.at) && ['Agreed', 'Declined'].includes(entry.response) &&
        typeof entry.reason === 'string' && entry.reason.length <= 1000), 'Invalid agreement history.');
    }
    unique(organization.assignments, 'person/item assignment', (item) => item.staff + '/' + item.doc);
  }
  unique(organizations, 'organization ID', (organization) => organization.id);
  return organizations;
}

export function mergeAdminChanges(existing, proposed, access) {
  validateOrganizations(proposed);
  const before = new Map(existing.map((organization) => [organization.id, organization]));
  const merged = new Map(before);
  for (const incoming of proposed) {
    const previous = before.get(incoming.id);
    requireValue(access.owner || access.memberships[incoming.id]?.role === 'admin', 'Organization access is required.');
    if (!access.owner) {
      requireValue(previous && incoming.name === previous.name && incoming.removed === previous.removed, 'Only the application owner can change organization availability or names.');
      const sameTenant = incoming.entraSettings?.tenantId?.toLowerCase() === previous.entraSettings?.tenantId?.toLowerCase();
      requireValue(sameTenant, 'Only the application owner can change an organization’s tenant.');
    }
    const oldStaff = new Map((previous?.staff || []).map((person) => [person.id, person]));
    const oldDocs = new Map((previous?.docs || []).map((document) => [document.id, document]));
    const oldAssignments = new Map((previous?.assignments || []).map((item) => [item.staff + '/' + item.doc, item]));
    requireValue([...oldStaff.keys()].every((id) => incoming.staff.some((person) => person.id === id)) &&
      [...oldDocs.keys()].every((id) => incoming.docs.some((document) => document.id === id)), 'Existing staff and item records must be retained.');
    for (const document of incoming.docs) {
      const old = oldDocs.get(document.id);
      if (!old) continue;
      const {archived: _oldArchived, ...oldVersion} = old;
      const {archived: _newArchived, ...newVersion} = document;
      requireValue(JSON.stringify(oldVersion) === JSON.stringify(newVersion), 'Publish a new version to change existing content.');
    }
    for (const person of incoming.staff) {
      const old = oldStaff.get(person.id);
      if (!sameIdentity(old?.entra, person.entra)) person.entraVerified = false;
      else person.entraVerified = old.entraVerified === true;
    }
    const assignments = incoming.assignments.map((item) => {
      const key = item.staff + '/' + item.doc;
      const original = oldAssignments.get(key);
      oldAssignments.delete(key);
      return {...(original || {staff: item.staff, doc: item.doc, due: item.due, assignedAt: Date.now()}), ...(item.reminded ? {reminded: item.reminded} : {})};
    });
    requireValue(!oldAssignments.size, 'Existing assignments must be retained.');
    merged.set(incoming.id, {...incoming, assignments});
  }
  return validateOrganizations([...merged.values()]);
}

export function recordResponse(organization, staffId, documentId, action, reason, now) {
  const document = organization.docs.find((item) => item.id === documentId);
  const record = organization.assignments.find((item) => item.staff === staffId && item.doc === documentId);
  if (!document || !record || document.archived) return null;
  const acknowledge = record.acknowledgedAt || (document.confirmation !== 'agree' ? record.done : undefined);
  const agree = !record.declinedAt && (record.agreedAt || (document.confirmation === 'agree' ? record.done : undefined));
  if (action === 'acknowledge') {
    record.acknowledgedAt = acknowledge || now;
  } else if (action === 'agree' || action === 'decline') {
    if (action === 'decline') requireValue(validText(reason, 1000), 'A decline reason is required.');
    if ((action === 'agree' && agree) || (action === 'decline' && record.declinedAt && record.declineReason === reason)) return record;
    if (record.declinedAt || agree) {
      (record.agreementHistory ||= []).push({at: record.declinedAt || agree, response: record.declinedAt ? 'Declined' : 'Agreed', reason: record.declineReason || ''});
    }
    if (action === 'agree') {
      record.agreedAt = now;
      delete record.declinedAt;
      delete record.declineReason;
    } else {
      record.declinedAt = now;
      record.declineReason = reason;
      delete record.agreedAt;
      const person = organization.staff.find((item) => item.id === staffId);
      const settings = organization.notificationSettings;
      const recipientIds = new Set(settings?.recipientIds || []);
      const legacyEmails = new Set((settings?.recipients || []).map((email) => email.toLowerCase()));
      const recipients = organization.staff.filter((item) => item.email &&
        (recipientIds.has(item.id) || legacyEmails.has(item.email.toLowerCase())));
      const contacts = recipients.length ? ' · Designated contacts: ' + recipients.map((item) => item.name).join(', ') : '';
      organization.log.unshift({at: now, message: 'Admin outreach requested for ' + person.name + ' · ' + document.title + ' · Version ' + document.version + '. Agreement declined.' + contacts});
    }
  } else {
    throw new BadRequest('Unknown response action.');
  }
  return record;
}
