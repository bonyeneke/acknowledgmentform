import {randomUUID} from 'node:crypto';
import {enabled,method,local,methods} from './public/methods.js';
import {matches} from './public/schedule.js';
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
  const owner = identity.bootstrap===true||(!identity.local&&sameIdentity(identity, ownerIdentity));
  const memberships = Object.create(null);
  for (const organization of state.organizations) {
    const c=state.controls?.['o'+organization.id],successor=c?.successor;
    if(organization.removed)continue;
    if(owner&&!successor){
      const linked = organization.staff.find(p=>sameIdentity(p.entra,identity));
      memberships[organization.id] = {role:'owner',roles:['owner'],grants:rights(['owner'],organization),staffId:linked?.id};
      continue;
    }
    if(identity.independent||owner){
      const p=organization.staff.find(p=>c?.links?.['u'+p.id]===identity.tenantId+'/'+identity.objectId&&enabled(p,organization));
      if(p){
       const ids=assigned(p);
       memberships[organization.id]={organizationOwner:p.id===successor,staffId:p.id,role:ids.includes('admin')?'admin':ids[0],roles:ids,grants:rights(ids,organization)};
      }
      continue;
    }
    if(identity.local&&organization.id!==identity.org)continue;
    if(!identity.local&&organization.entraSettings?.tenantId?.toLowerCase()!==identity.tenantId)continue;
    const person = organization.staff.find((item) => enabled(item,organization)&&(identity.local?local(item)&&item.localId===identity.objectId&&item.id===identity.staff&&method(item)===identity.provider:!local(item)&&sameIdentity(item.entra,identity)));
    if (person) {
      const ids=assigned(person);
      const protectedId=organization.staff.find(p=>sameIdentity(p.entra,ownerIdentity))?.id;
      memberships[organization.id]={organizationOwner:person.id===successor,role:ids.includes('admin')?'admin':ids[0], roles:ids, grants:rights(ids,organization), staffId:person.id, ...(ids.includes("admin")?{protectedId}:{})};
    }
  }
  return {owner, memberships};
}

function viewDocument(document, canReadContent) {
  const {id, title, version, kind, series, archived, scroll, confirmation, statement, filename} = document;
  const {answer,...extras}=document;
  return {...(document.level?{level:document.level,question:document.question,department:document.department,managerDay:document.managerDay,officerDay:document.officerDay}:{}),id, title, version, kind, series, archived, scroll, confirmation, ...(canReadContent ? {statement, filename} : {})};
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
      const {id,name,email,entra,entraVerified,department,manager,officer,pauseUntil}=p;
      const profile={department,manager,officer,pauseUntil,signIn:p.signIn,entraVerified};
      if(has('directory') && ordinary(p) && !sameIdentity(p.entra,ownerIdentity)) return [{...profile,id,name,email,entra,entraVerified,roles:assigned(p)}];
      if(has('reports') || (id===grant.staffId && (own.length || !grant.grants.length))) return [{...profile,id,name,email,restricted:true}];
      return [];
    });
    const {interval,unit} = organization.notificationSettings || {interval:1,unit:'days'};
    return [{id:organization.id,name:organization.name,signInMethods:organization.signInMethods,log:[],staff,assignments,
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
    if(organization.signInMethods!==undefined)requireValue(Array.isArray(organization.signInMethods)&&organization.signInMethods.length&&organization.signInMethods.every(k=>Object.hasOwn(methods,k)),'Select at least one sign-in method.');
    const custom=organization.customRoles ?? [];
    requireValue(Array.isArray(custom) && custom.every(r=>r && localId(r.id) && r.id.startsWith('custom-') &&
      validText(r.name,60) && Array.isArray(r.permissions) && r.permissions.length && r.permissions.every(v=>Object.hasOwn(permissions,v))), 'Invalid custom role.');
    unique(custom,'custom role',r=>r.id);
    const names = [...Object.values(accessRoles),'Application Owner','Platform Owner','Organization Owner',...custom.map(r=>r.name)].map(n=>n.trim().toLowerCase());
    requireValue(new Set(names).size===names.length,'Choose a unique role name.');
    const entra = organization.entraSettings;
    if (entra) requireValue(directoryId(entra.tenantId) && directoryId(entra.groupId), 'Invalid Entra settings.');
    for (const person of organization.staff) {
      requireValue(person && localId(person.id) && validText(person.name, 200), 'Invalid staff record.');
      requireValue(Object.hasOwn(methods,method(person))&&(!local(person)||person.email&&!person.entra&&!/[,;<>]/.test(person.email)),'Use a valid work email and only one sign-in method.');
      if(local(person))requireValue(organization.staff.filter(p=>p.email?.toLowerCase()===person.email.toLowerCase()).length===1,'Local email must be unique in the organisation.');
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
    for(const p of organization.staff){
      requireValue(!p.department||validText(p.department,80),'Invalid department.');
      for(const id of [p.manager,p.officer])requireValue(!id||(staffIds.has(id)&&id!==p.id),'Invalid reporting contact.');
      requireValue(!p.officer||organization.staff.some(s=>s.id===p.officer&&s.roles?.includes('compliance')),'Reassign staff before removing the compliance role.');
      requireValue(!p.pauseUntil||/^\d{4}-\d{2}-\d{2}$/.test(p.pauseUntil),'Invalid absence date.');
    }
    for(const d of organization.docs)if(d.level!==undefined){
      requireValue([1,2,3,4].includes(d.level)&&(!d.department||validText(d.department,80))&&Number.isInteger(d.managerDay)&&Number.isInteger(d.officerDay)&&d.managerDay>0&&d.managerDay<d.officerDay&&d.officerDay<=365,'Invalid campaign settings.');
      if(d.level>=3)requireValue(validText(d.question,500)&&['True','False'].includes(d.answer),'Assessment required.');
    }
    const settings = organization.notificationSettings;
    if (settings) {
      requireValue(!settings.holidays||(Array.isArray(settings.holidays)&&settings.holidays.every(d=>typeof d==="string"&&d.length===10)),"Invalid holiday list.");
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
    const platformWorkspace=access.owner&&(!previous||grant?.role==='owner');
    const full = platformWorkspace || grant?.role==='admin';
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
          const {id,name,email,entra,department,signIn}=person;
          roster.set(id,{...old,id,name,email,entra,department,signIn});
        }
        patch.staff=[...roster.values()];
      }
      if(has('publish')) {
        patch.docs=incoming.docs;
        patch.assignments=incoming.assignments;
      }
      if(has('directory')) {
        patch.assignments=[...patch.assignments];
        for(const person of patch.staff.filter(p=>!previous.staff.some(old=>old.id===p.id && old.department===p.department))) {
          for(const doc of patch.docs) if(matches(person,doc)&&!doc.archived && !patch.assignments.some(a=>a.staff===person.id && a.doc===doc.id))
            patch.assignments.push({staff:person.id,doc:doc.id,due:Date.now()+604800000});
        }
      }
      incoming=patch;
    }
    validateOrganizations([incoming]);
    if(!platformWorkspace&&!grant?.organizationOwner) {
      requireValue(JSON.stringify(incoming.customRoles||[])===JSON.stringify(previous.customRoles||[]),'Only the owner can configure custom roles.');
      for(const person of incoming.staff) {
        const old=previous.staff.find(p=>p.id===person.id);
        if(sameIdentity(old?.entra,ownerIdentity)||sameIdentity(person.entra,ownerIdentity))
          requireValue(JSON.stringify(old)===JSON.stringify(person),'Owner identity is protected.');
      }
    }
    if (!platformWorkspace&&!grant?.organizationOwner) {
      requireValue(previous && incoming.name === previous.name && incoming.removed === previous.removed, 'Only the owner can change organization availability or names.');
      const sameTenant = incoming.entraSettings?.tenantId?.toLowerCase() === previous.entraSettings?.tenantId?.toLowerCase();
      requireValue(sameTenant, 'Only the owner can change an organization’s tenant.');
    }
    if(!previous)incoming.autoInviteDefault=true;
    else if(previous.autoInviteDefault)incoming.autoInviteDefault=true;
    else delete incoming.autoInviteDefault;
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
      const initialInvite=old?.initialInvite;
      delete person.initialInvite;
      if(initialInvite!==undefined && old.email===person.email && method(old)===method(person) &&
         (local(person)||sameIdentity(old.entra,person.entra)))person.initialInvite=initialInvite;
      if(local(person)){
        const unchanged=old?.localId&&old.email===person.email&&method(old)===method(person);
        person.localId=unchanged?old.localId:randomUUID();
        person.entraVerified=!!(unchanged&&old.entraVerified);
        continue;
      }
      delete person.localId;
      if (!sameIdentity(old?.entra, person.entra)) person.entraVerified = false;
      else person.entraVerified = old.entraVerified === true;
    }
    const assignments = incoming.assignments.map((item) => {
      const key = item.staff + '/' + item.doc;
      const original = oldAssignments.get(key);
      if(!original)requireValue(matches(incoming.staff.find(p=>p.id===item.staff),incoming.docs.find(d=>d.id===item.doc)),'Staff member outside department.');
      oldAssignments.delete(key);
      return {...(original || {staff: item.staff, doc: item.doc, due: item.due, assignedAt: Date.now()}), ...(item.reminded ? {reminded: item.reminded} : {})};
    });
    requireValue(!oldAssignments.size, 'Existing assignments must be retained.');
    merged.set(incoming.id, {...incoming, assignments});
  }
  return validateOrganizations([...merged.values()]);
}

export function recordResponse(organization, staffId, documentId, action, reason, now, input={}, fresh=0) {
  const document = organization.docs.find((item) => item.id === documentId);
  const record = organization.assignments.find((item) => item.staff === staffId && item.doc === documentId);
  if (!document || !record || document.archived) return null;
  const acknowledge = record.acknowledgedAt || (document.confirmation !== 'agree' ? record.done : undefined);
  const agree = !record.declinedAt && (record.agreedAt || (document.confirmation === 'agree' ? record.done : undefined));
  if(document.level===1) requireValue(action==='acknowledge','Receipt only.');
  if(document.level>=2&&action==='agree'){
    requireValue(acknowledge,'Acknowledge before confirming.');
    if(document.level>=3)requireValue(input.answer===document.answer,'Incorrect answer. Review the policy and retry.');
    if(document.level===4)requireValue(input.declared===true&&fresh>0&&fresh<=now&&now-fresh<300000,'Declare compliance and sign in again.');
    if(!agree)record.verification={level:document.level,at:now,passed:document.level>=3,...(document.level===4?{declared:true,fresh}:{})};
  }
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
