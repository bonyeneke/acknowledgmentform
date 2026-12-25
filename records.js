export const directoryId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const localId = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(value);
import {accessRoles,assigned,ordinary,permissions,rights} from './public/roles.js';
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
      const linked = organization.staff.find(p=>sameIdentity(p.entra,identity));
      memberships[organization.id] = {role:'owner',roles:['owner'],grants:rights(['owner'],organization),staffId:linked?.id};
      continue;
    }
    if (organization.entraSettings?.tenantId?.toLowerCase() !== identity.tenantId) continue;
    const person = organization.staff.find((item) => item.entraVerified === true && sameIdentity(item.entra, identity));
    if (person) {
      const ids=assigned(person);
      const protectedId=organization.staff.find(p=>sameIdentity(p.entra,ownerIdentity))?.id;
      memberships[organization.id]={role:ids.includes('admin')?'admin':ids[0], roles:ids, grants:rights(ids,organization), staffId:person.id, ...(ids.includes("admin")?{protectedId}:{})};
    }
  }
  return {owner, memberships};
}

function viewDocument(document, canReadContent) {
  const {id, title, version, kind, series, archived, scroll, confirmation, statement, filename} = document;
  return {id, title, version, kind, series, archived, scroll, confirmation, ...(canReadContent ? {statement, filename} : {})};
}

export function projectState(state, access, ownerIdentity) {
  return state.organizations.flatMap((organization) => {
    const grant = access.memberships[organization.id];
    if (!grant) return [];
    if (grant.role === 'owner' || grant.role === 'admin') return [organization];
    const has = name => grant.grants.includes(name);
    const own = organization.assignments.filter(a=>a.staff===grant.staffId);
    const ownDocs = new Set(own.map(a=>a.doc));
    const assignments = has('reports') ? organization.assignments : own;
    const staff = organization.staff.flatMap(p=>{
      const {id,name,email,entra,entraVerified}=p;
      if(has('directory') && ordinary(p) && !sameIdentity(p.entra,ownerIdentity)) return [{id,name,email,entra,entraVerified,roles:assigned(p)}];
      if(has('reports') || (id===grant.staffId && (own.length || !grant.grants.length))) return [{id,name,email,restricted:true}];
      return [];
    });
    const {interval,unit} = organization.notificationSettings || {interval:1,unit:'days'};
    return [{id:organization.id,name:organization.name,log:[],staff,assignments,
      customRoles:(organization.customRoles||[]).filter(r=>grant.roles.includes(r.id)),
      ...(has('directory')?{entraSettings:organization.entraSettings}:{}),
      ...(has('notify')?{notificationSettings:{interval,unit}}:{}),
      docs:organization.docs.filter(d=>has('reports')||ownDocs.has(d.id)).map(d=>
        has('publish')?d:viewDocument(d,ownDocs.has(d.id)))}];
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
    const custom=organization.customRoles ?? [];
    requireValue(Array.isArray(custom) && custom.every(r=>r && localId(r.id) && r.id.startsWith('custom-') &&
      validText(r.name,60) && Array.isArray(r.permissions) && r.permissions.length && r.permissions.every(v=>Object.hasOwn(permissions,v))), 'Invalid custom role.');
    unique(custom,'custom role',r=>r.id);
    const names = [...Object.values(accessRoles),'Application Owner',...custom.map(r=>r.name)].map(n=>n.trim().toLowerCase());
    requireValue(new Set(names).size===names.length,'Choose a unique role name.');
    const entra = organization.entraSettings;
    if (entra) requireValue(directoryId(entra.tenantId) && directoryId(entra.groupId), 'Invalid Entra settings.');
    for (const person of organization.staff) {
      requireValue(person && localId(person.id) && validText(person.name, 200), 'Invalid staff record.');
      if (person.email) requireValue(typeof person.email === 'string' && person.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email), 'Invalid staff email.');
      if (person.roles !== undefined) requireValue(Array.isArray(person.roles) && person.roles.length &&
        person.roles.every(id=>roles.has(id)||custom.some(r=>r.id===id)), 'Invalid role assignment.');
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

export function mergeAdminChanges(existing, proposed, access, ownerIdentity) {
  requireValue(Array.isArray(proposed),'Expected organization records.');
  const before = new Map(existing.map((organization) => [organization.id, organization]));
  const merged = new Map(before);
  for (let incoming of proposed) {
    requireValue(incoming && Array.isArray(incoming.staff) && incoming.staff.every(p=>p && localId(p.id) && (!p.roles||Array.isArray(p.roles))), 'Invalid staff changes.');
    const previous = before.get(incoming?.id);
    const grant = access.memberships[incoming?.id];
    const full = access.owner || grant?.role==='admin';
    const has = name => grant?.grants?.includes(name);
    requireValue(full || has('directory') || has('publish'),'Organization access is required.');
    if (!full) {
      const patch = {...previous};
      if (has('directory')) {
        const roster = new Map(previous.staff.map(p=>[p.id,p]));
        for(const person of incoming.staff) {
          const old = roster.get(person.id);
          if(old && (!ordinary(old)||sameIdentity(old.entra,ownerIdentity))) {
            requireValue(person.restricted && person.email===old.email && person.name===old.name,'Protected staff record.');
            continue;
          }
          requireValue(ordinary(person) && !sameIdentity(person.entra,ownerIdentity),'Restricted staff changes.');
          const {id,name,email,entra}=person;
          roster.set(id,{...old,id,name,email,entra});
        }
        patch.staff=[...roster.values()];
      }
      if(has('publish')) {
        patch.docs=incoming.docs;
        patch.assignments=incoming.assignments;
      }
      if(has('directory')) {
        patch.assignments=[...patch.assignments];
        for(const person of patch.staff.filter(p=>!previous.staff.some(old=>old.id===p.id))) {
          for(const doc of patch.docs) if(!doc.archived && !patch.assignments.some(a=>a.staff===person.id && a.doc===doc.id))
            patch.assignments.push({staff:person.id,doc:doc.id,due:Date.now()+604800000});
        }
      }
      incoming=patch;
    }
    validateOrganizations([incoming]);
    if(!access.owner) {
      requireValue(JSON.stringify(incoming.customRoles||[])===JSON.stringify(previous.customRoles||[]),'Only the owner can configure custom roles.');
      for(const person of incoming.staff) {
        const old=previous.staff.find(p=>p.id===person.id);
        if(sameIdentity(old?.entra,ownerIdentity)||sameIdentity(person.entra,ownerIdentity))
          requireValue(JSON.stringify(old)===JSON.stringify(person),'Owner identity is protected.');
      }
    }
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
