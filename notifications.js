import {enabled} from './public/methods.js';
import {invitations} from './invitations.js';
import {Conflict} from './storage.js';
import {escalation,due, outstanding} from './public/schedule.js';

export async function gateway(message) {
  const response = await fetch('http://127.0.0.1:2525/api/email/send', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'content-type':'application/json'}, body:JSON.stringify(message)
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const result = await response.json();
  if (result?.success !== true || !result.messageId) throw Error('Unconfirmed');
  return result.messageId;
}

function plan(org, person, book, now, manual) {
  if(!enabled(person,org))return [];
  const docs = new Map(org.docs.map(d => [d.id,d]));
  const fresh = [], pending = [];
  for (const item of org.assignments) {
    const doc = docs.get(item.doc);
    if (person.pauseUntil>=new Date(now+3600000).toISOString().slice(0,10) || item.staff !== person.id || !outstanding(item,doc)) continue;
    const key = person.id + '/' + doc.id;
    const record = book.items[key] || {};
    if (record.retry > now) continue;
    const entry = {key, title:doc.title, version:doc.version, deadline:item.due};
    if (item.assignedAt && !record.last) fresh.push(entry);
    else if (due(now,record.last,org.notificationSettings,manual)) pending.push(entry);
  }
  const alerts=escalation(org,person,now).filter(e=>!book.items[e.key]?.last && !(book.items[e.key]?.retry>now));
  return [fresh,pending,alerts];
}

export function notifications({storage, origin, deliver = gateway, clock = Date.now}) {
  const activation=invitations({storage,origin,deliver,clock});
  const read = async key => {
    const row = await storage.read(key);
    return [row ? JSON.parse(row.bytes) : null,row?.revision ?? null];
  };
  const keyFor = id => 'notifications/' + id;
  const state = async () => (await read('state.json'))[0]?.organizations || [];
  const history = async id => (await read(keyFor(id)))[0]?.log || [];
  async function run(id, manual = false, snapshot) {
    const key = keyFor(id);
    const [saved,revision] = await read(key);
    const book = saved || {items:{},log:[]};
    const result = {accepted:0,failed:0};
    if (book.until > clock()) return {...result,busy:true};
    let rev = revision;
    async function persist(until) {
      book.until = until;
      rev = await storage.write(key,Buffer.from(JSON.stringify(book)),rev);
    }
    const current = async () => (await state()).find(o => o.id === id && !o.removed);
    const org = snapshot || await current();
    if (!org) return result;
    const people = org.staff.filter(person => plan(org,person,book,clock(),manual).some(list => list.length));
    if (!manual && (!book.checked || clock()-book.checked>=300000)) {
      book.checked=clock();
      if(!people.length) await persist(0);
    }
    if (!people.length) return result;
    try {
      // Revision-checked lease across processes. Reserve each batch before contacting the gateway.
      await persist(clock()+90000);
      for (const person of people) {
        for (const index of [0,1,2]) {
          const latest = await current();
          if (!latest) break;
          const target = latest.staff.find(p => p.id === person.id);
          const entries = plan(latest,target,book,clock(),manual)[index];
          if (!entries?.length) continue;
          const kind = index===2?'Escalation':index ? 'Reminder' : 'New assignment';
          const now = clock();
          for (const {key} of entries) (book.items[key] ||= {}).retry = now + 900000;
          await persist(now+90000);
          let status;
          try {
            if (!target.email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(target.email)) throw Error('Missing email');
            const lines = entries.map(e => '- ' + e.title + ' (v' + e.version + ') — due ' +
              new Date(e.deadline).toLocaleDateString('en-GB',{timeZone:'Africa/Lagos'}));
            const receipt = await deliver({to:[target.email],subject:kind + ' — Staff Acknowledgments',
              text:['Hello '+target.name+',','','Please review the following items for '+latest.name+':',
                ...lines,'','Sign in to review and respond: '+origin+'/'].join('\n')});
            status = 'accepted by gateway (' + receipt + ')';
            for (const e of entries) book.items[e.key] = {last:now};
            result.accepted++;
          } catch (error) {
            const reason = /^(Missing email|HTTP \d{3}|Unconfirmed)$/.test(error.message) ? error.message : 'Gateway unavailable or timed out';
            status = 'failed — ' + reason;
            for (const e of entries) {
              const record = book.items[e.key];
              record.failures = (record.failures || 0)+1;
              record.retry = now + Math.min(1440,15 * 2 ** (record.failures-1))*60000;
            }
            result.failed++;
          }
          book.log.unshift({at:now,keys:entries.map(e=>e.key),delivery:kind+' '+status+' / '+target.name,message:kind+' '+status+' · '+target.name+' · '+entries.map(e=>e.title).join(', ')});
          if(book.log.length>500)(book.older||=[]).push(...book.log.splice(500));
          await persist(clock()+90000);
        }
      }
      await persist(0);
      return result;
    } catch (error) {
      if (error instanceof Conflict) return {...result,busy:true};
      throw error;
    }
  }
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const org of await state()) if (!org.removed) {
        try { await activation.run(org.id); } catch { console.error('Invitation processing failed',org.id); }
        try { await run(org.id,false,org); } catch { console.error('Notification check failed for',org.id); }
      }
    } catch { console.error('Notification storage unavailable'); }
    finally { running = false; }
  }
  return {run,history,evidenceHistory:async id=>{const b=(await read(keyFor(id)))[0];return [...(b?.log||[]),...(b?.older||[])]},tick,checked:async id=>(await read(keyFor(id)))[0]?.checked,activation,start(){setInterval(tick,60000).unref();void tick();}};
}
