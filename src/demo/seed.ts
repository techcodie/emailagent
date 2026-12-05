/**
 * Loads the demo: an invented costume platform with features, 60 contacts, one weekly email sent
 * in two waves with its numbers, one waiting for an OK, eight replies and a timeline over the last
 * ten days. Rows are inserted directly (it is fixture data) and every one is listed in `demo_rows`,
 * so "Remove demo data" deletes exactly these. Demo mode forces email into files.
 */
import type { ReplySuggestion } from '../api/contract.js';
import type { Runtime } from '../runtime.js';
import { writeSettings } from '../settings/store.js';
import type { Fact, NewCampaign } from '../types.js';
import { publishUpdate, type NewUpdate } from '../updates/publish.js';
import { emailHash } from '../util/crypto.js';
import { localDay } from '../util/time.js';
import { ApiHttpError } from '../web/api/context.js';
import { ASKED_BY_PHONE_PERSON, DEMO_FEATURES, DEMO_REPLIES, DEMO_SETTINGS, demoPeople, MAILBOX_FULL_PERSON, UNSUBSCRIBED_PERSON, type DemoPerson } from './fixtures.js';

type Row = Record<string, unknown>;

const SITE = 'https://www.example.com';
const EMAILED = 44; // people 0-43, all in "fashion"
const CAN_EMAIL_NOT_EMAILED = 3; // people 44-46, "film_ott"
const MANUAL_DNE = 59;
const CLICKERS = [0, 1, 2, 3, 10, 12, 15, 20, 30];
const WAVE_ONE = 9;

interface Seeder {
  rt: Runtime;
  now: Date;
  track(tbl: string, key: string | number): void;
}

function at(s: Seeder, daysAgo: number, hourUtc = 5, minute = 30): string {
  const d = new Date(s.now.getTime() - daysAgo * 86_400_000);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}

function count(rt: Runtime, sql: string): number {
  return Number((rt.store.db.prepare(sql).get() as Row).n);
}

function seedSettings(s: Seeder, actor: string): void {
  const locked = new Set(s.rt.lockedKeys());
  const saved = new Set((s.rt.store.db.prepare('SELECT key FROM settings').all() as Row[]).map((r) => String(r.key)));
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(DEMO_SETTINGS)) {
    if (locked.has(key) || saved.has(key)) continue;
    values[key] = value;
    s.track('settings', key);
  }
  writeSettings(s.rt.store, s.rt.cfg.tokenSecret, values, actor);
}

function seedFeatures(s: Seeder): void {
  const insert = s.rt.store.db.prepare(
    `INSERT INTO features (id, name, url, status, audience, priority, angle_hint, images, source, position, created_at, updated_at)
     VALUES (?, ?, ?, 'live', ?, 1, ?, ?, 'demo', ?, ?, ?)`,
  );
  DEMO_FEATURES.forEach((f, i) => {
    const image = { id: `${f.id}-cover`, url: `/demo/${f.id}.svg`, alt: `${f.name}: an illustration`, owner: 'Rangmanch design team', license: 'owned', confirmed: true, showsPeople: false, peopleRelease: false, aiMade: false, bytes: null };
    insert.run(f.id, f.name, `${SITE}${f.path}`, JSON.stringify(f.audience), f.description, JSON.stringify([image]), i, at(s, 12), at(s, 12));
    s.track('features', f.id);
  });
}

function seedContacts(s: Seeder, people: DemoPerson[]): number[] {
  const db = s.rt.store.db;
  const insert = db.prepare(
    `INSERT INTO contacts (email, email_hash, name, company, role, segment, country, source, last_activity_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'IN', ?, ?, ?, ?)`,
  );
  const consent = db.prepare(
    `INSERT INTO consents (contact_id, status, method, where_text, consented_at, proof, topics, updated_at)
     VALUES (?, 'granted', ?, ?, ?, ?, '[]', ?)`,
  );
  const ids: number[] = [];
  people.forEach((p, i) => {
    const segment = i < EMAILED ? 'fashion' : 'film_ott';
    const created = at(s, 10, 4, i % 60);
    const id = Number(
      insert.run(p.email, emailHash(p.email), p.name, p.company, p.role, segment, i < EMAILED + CAN_EMAIL_NOT_EMAILED ? 'Signup form' : 'Trade fair visitor list', at(s, 20 + (i % 15)), created, created)
        .lastInsertRowid,
    );
    ids.push(id);
    s.track('contacts', id);
    if (i < EMAILED + CAN_EMAIL_NOT_EMAILED) {
      consent.run(id, i % 4 === 0 ? 'written_reply' : 'form', i % 4 === 0 ? 'Reply to our trade fair email' : 'Newsletter signup on example.com', at(s, 40 + (i % 30)), 'Signup form export, kept in the shared drive', created);
    }
  });
  return ids;
}

/** Puts a person on Do not email the way the real flows would. */
function suppress(s: Seeder, person: DemoPerson, contactId: number, reason: string, daysAgo: number): void {
  const hash = emailHash(person.email);
  s.rt.store.db.prepare('INSERT OR IGNORE INTO suppressions (email_hash, reason, detail, source, created_at) VALUES (?, ?, NULL, ?, ?)').run(hash, reason, 'demo', at(s, daysAgo, 8));
  s.track('suppressions', hash);
  if (reason !== 'hard_bounce' && reason !== 'manual') {
    s.rt.store.db.prepare("UPDATE consents SET status = 'withdrawn', withdrawn_at = ?, withdrawal_method = ? WHERE contact_id = ?").run(at(s, daysAgo, 8), reason, contactId);
  }
}

function qaPass(when: string): NewCampaign['qa'] {
  return {
    verdict: 'pass',
    checks: [
      { level: 'info', code: 'facts', message: 'Every sentence rests on a fact quoted from your website.' },
      { level: 'info', code: 'length', message: 'Short and easy to read on a phone.' },
      { level: 'info', code: 'links', message: 'The only link goes to your own website.' },
    ],
    ai: null,
    checkedAt: when,
  };
}

function campaign(s: Seeder, input: Omit<NewCampaign, 'runId' | 'qa' | 'writer' | 'claimMap'> & { facts: Fact[] }): number {
  const created = s.rt.store.createCampaign({
    ...input,
    runId: null,
    claimMap: input.paragraphs.map((sentence, i) => ({ sentence, factIds: [input.facts[i % input.facts.length]?.id ?? 'f1'] })),
    qa: qaPass(s.now.toISOString()),
    writer: 'offline-template',
  });
  s.track('campaigns', created.id);
  return created.id;
}

function seedSentEmail(s: Seeder, people: DemoPerson[], ids: number[]): { id: number; subject: string; messageIds: string[] } {
  const subject = '2,000 fabrics, one library: swatches to your studio';
  const id = campaign(s, {
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'sent',
    subject,
    preheader: 'Feel the fabric before you order it.',
    paragraphs: [
      'Our Fabric Library now lists over 2,000 fabrics, each with its price per metre.',
      'Pick the ones you like and we send swatches to your studio, so you can feel them first.',
      'It is the quickest way to plan a collection without visiting ten markets.',
    ],
    linkText: 'Explore the Fabric Library',
    linkUrl: `${SITE}/fabrics`,
    image: { id: 'fabric-library-cover', url: '/demo/fabric-library.svg', alt: 'Fabric Library: an illustration' },
    facts: [
      { id: 'f1', fact: 'The library lists over 2,000 fabrics with prices per metre.', quote: 'Over 2,000 fabrics, each with a price per metre.' },
      { id: 'f2', fact: 'Swatches can be ordered to your studio.', quote: 'Order swatches to your studio before you buy.' },
    ],
  });
  s.rt.store.db
    .prepare(
      `UPDATE campaigns SET created_at = ?, updated_at = ?, approval_requested_at = ?, expires_at = ?, approved_at = ?, approved_by = ?,
         send_at = ?, sent_at = ? WHERE id = ?`,
    )
    .run(at(s, 9, 4, 30), at(s, 7, 6), at(s, 9, 4, 31), at(s, 7, 4, 31), at(s, 9, 10), 'app (Owner)', at(s, 8), at(s, 7, 6), id);

  const tz = s.rt.cfg.schedule.timezone;
  const insert = s.rt.store.db.prepare(
    `INSERT INTO recipients (campaign_id, contact_id, email, first_name, consent_at, wave, status, attempts, message_id, sent_at, local_day)
     VALUES (?, ?, ?, ?, ?, ?, 'sent', 1, ?, ?, ?)`,
  );
  const messageIds: string[] = [];
  for (let i = 0; i < EMAILED; i += 1) {
    const person = people[i] as DemoPerson;
    const wave = i < WAVE_ONE ? 1 : 2;
    const sentAt = wave === 1 ? at(s, 8, 5, 30 + i) : at(s, 7, 5, 30 + ((i - WAVE_ONE) % 30));
    const messageId = `<demo-${id}-${ids[i]}@example.com>`;
    messageIds.push(messageId);
    insert.run(id, ids[i], person.email, person.name.split(' ')[0], at(s, 40), wave, messageId, sentAt, localDay(new Date(sentAt), tz));
    s.track('recipients', `${id}:${ids[i]}`);
  }
  seedEvents(s, people, ids, id);
  return { id, subject, messageIds };
}

function seedEvents(s: Seeder, people: DemoPerson[], ids: number[], campaignId: number): void {
  const insert = s.rt.store.db.prepare('INSERT INTO email_events (campaign_id, contact_id, email_hash, type, detail, created_at) VALUES (?, ?, ?, ?, NULL, ?)');
  const add = (i: number, type: string, daysAgo: number, hour: number): void => {
    const person = people[i] as DemoPerson;
    const result = insert.run(campaignId, ids[i], emailHash(person.email), type, at(s, daysAgo, hour, i % 60));
    s.track('email_events', Number(result.lastInsertRowid));
  };
  for (let i = 0; i < EMAILED; i += 1) {
    if (i === MAILBOX_FULL_PERSON) add(i, 'soft_bounce', 7, 6);
    else add(i, 'delivery', i < WAVE_ONE ? 8 : 7, 6);
  }
  CLICKERS.forEach((i, n) => add(i, 'click', n < 4 ? 7 : 6, 9));
  add(UNSUBSCRIBED_PERSON, 'unsubscribe', 6, 12);
  suppress(s, people[ASKED_BY_PHONE_PERSON] as DemoPerson, ids[ASKED_BY_PHONE_PERSON] as number, 'manual', 12);
  suppress(s, people[UNSUBSCRIBED_PERSON] as DemoPerson, ids[UNSUBSCRIBED_PERSON] as number, 'unsubscribed', 6);
}

function seedPendingEmail(s: Seeder): { id: number; subject: string } {
  const subject = 'Period costumes for your next shoot, delivered and collected';
  const id = campaign(s, {
    featureId: 'period-wardrobe',
    segment: 'film_ott',
    status: 'pending_approval',
    subject,
    preheader: 'Researched costumes from the 1920s to the 1990s.',
    paragraphs: [
      'Our Period Wardrobe has researched costumes for shoots set from the 1920s to the 1990s.',
      'Rent them for the days you need, and we deliver to the set and collect them afterwards.',
      'Your team spends its time on fittings, not on hunting through warehouses.',
    ],
    linkText: 'See the Period Wardrobe',
    linkUrl: `${SITE}/period-wardrobe`,
    image: { id: 'period-wardrobe-cover', url: '/demo/period-wardrobe.svg', alt: 'Period Wardrobe Rentals: an illustration' },
    facts: [
      { id: 'f1', fact: 'Costumes cover the 1920s to the 1990s.', quote: 'Researched costumes from the 1920s to the 1990s.' },
      { id: 'f2', fact: 'Costumes are delivered to the set and collected afterwards.', quote: 'We deliver to your set and collect after the shoot.' },
    ],
  });
  const requested = new Date(s.now.getTime() - 60 * 60_000).toISOString();
  const expires = new Date(s.now.getTime() + s.rt.cfg.rules.approvalTtlHours * 3_600_000).toISOString();
  s.rt.store.db.prepare('UPDATE campaigns SET created_at = ?, updated_at = ?, approval_requested_at = ?, expires_at = ? WHERE id = ?').run(requested, requested, requested, expires, id);
  return { id, subject };
}

function suggestionJson(s: Seeder, reply: (typeof DEMO_REPLIES)[number], when: string): string | null {
  if (!reply.suggestion) return null;
  const value: ReplySuggestion = {
    text: reply.suggestion.text,
    by: reply.suggestion.by,
    usedFacts: reply.suggestion.usesFact ? [{ fact: 'The library lists over 2,000 fabrics with prices per metre.', quote: 'Over 2,000 fabrics, each with a price per metre.', url: `${SITE}/fabrics` }] : [],
    note: reply.suggestion.note,
    updatedAt: when,
  };
  return JSON.stringify(value);
}

function seedThreads(s: Seeder, people: DemoPerson[], ids: number[], sent: { id: number; subject: string; messageIds: string[] }): Array<{ threadId: number; reply: (typeof DEMO_REPLIES)[number] }> {
  const db = s.rt.store.db;
  const thread = db.prepare(
    `INSERT INTO mail_threads (contact_id, contact_email, campaign_id, subject, label, summary, needs_reply, unread, done, suggestion, last_message_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const message = db.prepare(
    `INSERT INTO mail_messages (thread_id, direction, kind, message_id, in_reply_to, refs, from_email, from_name, to_json, subject, text_body, label, summary, triage_by, sent_by, sent_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ourText = 'Our Fabric Library now lists over 2,000 fabrics, each with its price per metre.\n\nPick the ones you like and we send swatches to your studio, so you can feel them first.\n\nExplore the Fabric Library: https://www.example.com/fabrics';
  const out: Array<{ threadId: number; reply: (typeof DEMO_REPLIES)[number] }> = [];
  DEMO_REPLIES.forEach((reply, n) => {
    const person = people[reply.person] as DemoPerson;
    const contactId = ids[reply.person] as number;
    const ourId = sent.messageIds[reply.person] as string;
    const when = at(s, reply.daysAgo, 7 + n, 10 + n * 3);
    const done = reply.label === 'not_interested' || reply.label === 'other' ? 1 : 0;
    const threadId = Number(
      thread.run(contactId, person.email, sent.id, `Re: ${sent.subject}`, reply.label, reply.summary, reply.needsReply ? 1 : 0, reply.daysAgo <= 3 ? 1 : 0, done, suggestionJson(s, reply, when), when, when, when)
        .lastInsertRowid,
    );
    s.track('mail_threads', threadId);
    const sentAt = reply.person < WAVE_ONE ? at(s, 8, 5, 30 + reply.person) : at(s, 7, 5, 30 + ((reply.person - WAVE_ONE) % 30));
    const ours = message.run(threadId, 'out', 'campaign', ourId, null, '[]', 'hello@example.com', 'Rangmanch Costumes', JSON.stringify([person.email]), sent.subject, ourText, null, null, null, null, sentAt, sentAt);
    s.track('mail_messages', Number(ours.lastInsertRowid));
    const theirs = message.run(
      threadId,
      'in',
      reply.kind,
      `<demo-reply-${n + 1}@${person.email.split('@')[1]}>`,
      ourId,
      JSON.stringify([ourId]),
      person.email,
      person.name,
      JSON.stringify(['hello@example.com']),
      `Re: ${sent.subject}`,
      `${reply.text}\n\n${person.name.split(' ')[0]}`,
      reply.label,
      reply.summary,
      reply.kind === 'auto' ? 'rules' : 'claude',
      null,
      when,
      when,
    );
    s.track('mail_messages', Number(theirs.lastInsertRowid));
    if (reply.label === 'unsubscribe_request') suppress(s, person, contactId, 'remove_me_reply', reply.daysAgo);
    out.push({ threadId, reply });
  });
  return out;
}

/** Matches the inbox's update titles; a reply labelled "other" is just "Reply from Vikram". */
const LABEL_WORDS: Record<string, string> = {
  interested: 'interested',
  question: 'has a question',
  wants_call: 'wants a call',
  not_interested: 'not interested',
  unsubscribe_request: 'asked to stop emails',
  out_of_office: 'out of office',
};

function seedUpdates(s: Seeder, people: DemoPerson[], ids: number[], sent: { id: number; subject: string }, pending: { id: number; subject: string }, threads: Array<{ threadId: number; reply: (typeof DEMO_REPLIES)[number] }>): void {
  const list: NewUpdate[] = [
    { kind: 'contacts.imported', tone: 'good', title: '60 contacts imported (44 can be emailed)', href: '/contacts', at: at(s, 10, 4, 10), actor: 'Owner' },
    { kind: 'email.drafted', tone: 'neutral', title: `Draft written: "${sent.subject}"`, href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 9, 4, 30), actor: 'Automatic' },
    { kind: 'email.checks_passed', tone: 'good', title: 'Checks passed', href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 9, 4, 30) },
    { kind: 'email.approval_requested', tone: 'attention', title: `Waiting for your OK: "${sent.subject}"`, href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 9, 4, 31) },
    { kind: 'email.approved', tone: 'good', title: 'Approved by the owner. Sends Tuesday at 11:00', href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 9, 10), actor: 'Owner' },
    { kind: 'email.sending_started', tone: 'neutral', title: 'Sending started', href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 8, 5, 30) },
    { kind: 'email.wave_sent', tone: 'good', title: `Wave 1 sent to ${WAVE_ONE} people`, href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 8, 5, 45) },
    { kind: 'email.wave_sent', tone: 'good', title: `Wave 2 sent to ${EMAILED - WAVE_ONE} people`, href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 7, 6, 5) },
    { kind: 'email.finished', tone: 'good', title: `Finished: sent to ${EMAILED} people`, href: `/emails/${sent.id}`, campaignId: sent.id, at: at(s, 7, 6, 6) },
    {
      kind: 'contact.unsubscribed',
      tone: 'neutral',
      title: `${(people[UNSUBSCRIBED_PERSON] as DemoPerson).name.split(' ')[0]} unsubscribed`,
      href: `/contacts/${ids[UNSUBSCRIBED_PERSON]}`,
      contactId: ids[UNSUBSCRIBED_PERSON] ?? null,
      at: at(s, 6, 12, 8),
    },
    { kind: 'report.ready', tone: 'neutral', title: 'Weekly report ready', href: '/emails', at: at(s, 4, 3, 30), actor: 'Automatic' },
    { kind: 'email.drafted', tone: 'neutral', title: `Draft written: "${pending.subject}"`, href: `/emails/${pending.id}`, campaignId: pending.id, at: new Date(s.now.getTime() - 62 * 60_000).toISOString(), actor: 'Automatic' },
    { kind: 'email.checks_passed', tone: 'good', title: 'Checks passed', href: `/emails/${pending.id}`, campaignId: pending.id, at: new Date(s.now.getTime() - 61 * 60_000).toISOString() },
    { kind: 'email.approval_requested', tone: 'attention', title: `Waiting for your OK: "${pending.subject}"`, href: `/emails/${pending.id}`, campaignId: pending.id, at: new Date(s.now.getTime() - 60 * 60_000).toISOString() },
  ];
  for (const { threadId, reply } of threads) {
    const person = people[reply.person] as DemoPerson;
    const first = person.name.split(' ')[0] as string;
    const when = new Date(Date.parse(at(s, reply.daysAgo, 7, 0)) + 30 * 60_000).toISOString();
    list.push({
      kind: 'reply.received',
      tone: reply.label === 'interested' || reply.label === 'wants_call' ? 'good' : 'neutral',
      title: LABEL_WORDS[reply.label] ? `Reply from ${first}: ${LABEL_WORDS[reply.label]}` : `Reply from ${first}`,
      body: reply.summary,
      href: `/inbox/${threadId}`,
      threadId,
      contactId: ids[reply.person] ?? null,
      campaignId: sent.id,
      label: reply.label,
      at: when,
    });
    if (reply.label === 'unsubscribe_request') {
      list.push({ kind: 'contact.do_not_email', tone: 'attention', title: `${first} asked to stop emails. Added to Do not email`, href: `/contacts/${ids[reply.person]}`, contactId: ids[reply.person] ?? null, at: when });
    }
  }
  list.sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? -1 : 1));
  list.forEach((u, i) => {
    const item = publishUpdate(s.rt.store, { ...u, dedupeKey: `demo:${i}` });
    if (item) s.track('updates', item.id);
  });
}

export function seedDemo(rt: Runtime, actor: string): { rows: number } {
  if (rt.demo) throw new ApiHttpError(409, 'conflict', 'Demo data is already loaded.');
  if (count(rt, 'SELECT COUNT(*) AS n FROM campaigns') > 0 || count(rt, 'SELECT COUNT(*) AS n FROM contacts') > 0) {
    throw new ApiHttpError(409, 'conflict', 'Demo data can only be added to an empty app. You already have contacts or emails.');
  }
  const track = rt.store.db.prepare('INSERT OR IGNORE INTO demo_rows (tbl, row_key) VALUES (?, ?)');
  const s: Seeder = { rt, now: rt.now(), track: (tbl, key) => void track.run(tbl, String(key)) };
  rt.store.tx(() => {
    seedSettings(s, actor);
    seedFeatures(s);
    const people = demoPeople(60);
    const ids = seedContacts(s, people);
    suppress(s, people[MANUAL_DNE] as DemoPerson, ids[MANUAL_DNE] as number, 'manual', 9);
    const sent = seedSentEmail(s, people, ids);
    const pending = seedPendingEmail(s);
    const threads = seedThreads(s, people, ids, sent);
    seedUpdates(s, people, ids, sent, pending, threads);
    rt.store.setMeta('demo_mode', '1');
    rt.store.setMeta('features_imported_at', s.now.toISOString());
    const auditId = rt.store.audit(actor, 'demo.load', null, { contacts: people.length });
    const loaded = rt.store.db.prepare('SELECT id FROM updates WHERE dedupe_key = ?').get(`audit:${auditId}`) as Row | undefined;
    if (loaded) s.track('updates', Number(loaded.id));
    markOlderUpdatesRead(s);
  });
  return { rows: count(rt, 'SELECT COUNT(*) AS n FROM demo_rows') };
}

/** How many of the newest demo updates stay unread for the people already in the app. */
export const DEMO_UNREAD_UPDATES = 3;

/** The bell starts with the few updates that matter, not a count of everything the demo made. */
function markOlderUpdatesRead(s: Seeder): void {
  const db = s.rt.store.db;
  const row = db.prepare('SELECT id FROM updates ORDER BY id DESC LIMIT 1 OFFSET ?').get(DEMO_UNREAD_UPDATES) as Row | undefined;
  if (!row) return;
  db.prepare(
    `INSERT INTO update_reads (user_id, last_read_id, updated_at) SELECT id, ?, ? FROM users WHERE true
     ON CONFLICT(user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`,
  ).run(Number(row.id), s.now.toISOString());
}

