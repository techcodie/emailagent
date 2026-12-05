/**
 * Contacts for the app and for Claude. "Standing" is the one word that matters: can be emailed
 * (consent on record, not on Do not email), kept only (no consent: never emailed) or do not email.
 * Adding a contact needs a consent record to make them emailable; without one they are kept only.
 */
import type {
  ConsentInputBody,
  ConsentView,
  ContactDetail,
  ContactFilter,
  ContactInput,
  ContactListItem,
  ContactPatch,
  ContactsPage,
  ContactsQuery,
  ContactStanding,
} from '../api/contract.js';
import { isEmail } from '../config.js';
import type { Runtime } from '../runtime.js';
import type { ConsentInput } from '../types.js';
import { normalizeEmail } from '../util/crypto.js';
import { localDay } from '../util/time.js';
import { ApiHttpError } from '../web/api/context.js';
import { contactHistory, contactThreads, doNotEmailReason } from './history.js';

type Row = Record<string, unknown>;

const STANDING_SQL = `CASE WHEN s.email_hash IS NOT NULL THEN 'do_not_email'
  WHEN cs.status = 'granted' THEN 'can_email' ELSE 'kept_only' END`;

const BASE_FROM = `FROM contacts c
  LEFT JOIN consents cs ON cs.contact_id = c.id
  LEFT JOIN suppressions s ON s.email_hash = c.email_hash`;

const MAX_LIMIT = 200;

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** LIKE with the person's own % and _ taken literally. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function filtersOf(q: ContactsQuery): { where: string[]; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  const text = (q.q ?? '').trim().toLowerCase();
  if (text) {
    where.push("(lower(c.email) LIKE ? ESCAPE '\\' OR lower(COALESCE(c.name, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(c.company, '')) LIKE ? ESCAPE '\\')");
    const p = likePattern(text);
    args.push(p, p, p);
  }
  if (q.segment) {
    where.push('c.segment = ?');
    args.push(q.segment);
  }
  return { where, args };
}

function toListItem(rt: Runtime, r: Row): ContactListItem {
  const segment = String(r.segment);
  return {
    id: Number(r.id),
    name: str(r.name),
    email: String(r.email),
    company: str(r.company),
    segment,
    segmentLabel: rt.cfg.segments.find((s) => s.id === segment)?.label ?? segment,
    standing: String(r.standing) as ContactStanding,
    consentAt: r.consent_status === 'granted' ? str(r.consented_at) : null,
    lastEmailedAt: str(r.last_emailed_at),
    lastReplyLabel: (str(r.last_reply_label) ?? null) as ContactListItem['lastReplyLabel'],
  };
}

const LIST_COLUMNS = `c.*, ${STANDING_SQL} AS standing, cs.status AS consent_status, cs.consented_at,
  (SELECT MAX(r.sent_at) FROM recipients r WHERE r.contact_id = c.id AND r.status = 'sent') AS last_emailed_at,
  (SELECT t.label FROM mail_threads t WHERE t.contact_id = c.id AND t.label IS NOT NULL ORDER BY t.last_message_at DESC LIMIT 1) AS last_reply_label`;

export function searchContacts(rt: Runtime, q: ContactsQuery): ContactsPage {
  const { where, args } = filtersOf(q);
  const filter: ContactFilter = q.filter ?? 'all';
  const limit = Math.min(Math.max(Math.trunc(Number(q.limit ?? 50)) || 50, 1), MAX_LIMIT);
  const offset = /^\d{1,7}$/.test(q.cursor ?? '') ? Number(q.cursor) : 0;
  const base = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  // Counts follow the search and group, so the filter chips say what each one would show.
  const countRows = rt.store.db.prepare(`SELECT ${STANDING_SQL} AS standing, COUNT(*) AS n ${BASE_FROM} ${base} GROUP BY 1`).all(...args) as Row[];
  const counts: Record<ContactFilter, number> = { all: 0, can_email: 0, kept_only: 0, do_not_email: 0 };
  for (const r of countRows) {
    counts[String(r.standing) as ContactStanding] = Number(r.n);
    counts.all += Number(r.n);
  }

  const standingWhere = filter === 'all' ? '' : `${base ? ' AND' : 'WHERE'} ${STANDING_SQL} = ?`;
  const rows = rt.store.db
    .prepare(`SELECT ${LIST_COLUMNS} ${BASE_FROM} ${base}${standingWhere} ORDER BY lower(COALESCE(c.name, c.email)), c.id LIMIT ? OFFSET ?`)
    .all(...args, ...(filter === 'all' ? [] : [filter]), limit + 1, offset) as Row[];
  const more = rows.length > limit;
  return { items: rows.slice(0, limit).map((r) => toListItem(rt, r)), nextCursor: more ? String(offset + limit) : null, counts };
}

function consentView(r: Row | undefined): ConsentView {
  if (!r) {
    return { status: 'none', method: null, at: null, where: null, proof: null, noticeVersion: null, wording: null, withdrawnAt: null, withdrawalMethod: null };
  }
  return {
    status: String(r.status) as ConsentView['status'],
    method: (str(r.method) ?? null) as ConsentView['method'],
    at: str(r.consented_at),
    where: str(r.where_text),
    proof: str(r.proof),
    noticeVersion: str(r.notice_version),
    wording: str(r.wording),
    withdrawnAt: str(r.withdrawn_at),
    withdrawalMethod: str(r.withdrawal_method),
  };
}

export function getContactDetail(rt: Runtime, id: number): ContactDetail | null {
  const row = rt.store.db.prepare(`SELECT ${LIST_COLUMNS} ${BASE_FROM} WHERE c.id = ?`).get(id) as Row | undefined;
  if (!row) return null;
  const consent = rt.store.db.prepare('SELECT * FROM consents WHERE contact_id = ?').get(id) as Row | undefined;
  const dne = rt.store.db.prepare('SELECT reason, created_at FROM suppressions WHERE email_hash = ?').get(String(row.email_hash)) as Row | undefined;
  return {
    contact: {
      ...toListItem(rt, row),
      role: str(row.role),
      country: str(row.country),
      source: str(row.source),
      lastActivityAt: str(row.last_activity_at),
      createdAt: String(row.created_at),
    },
    consent: consentView(consent),
    doNotEmail: dne ? { reason: doNotEmailReason(String(dne.reason)), at: String(dne.created_at) } : null,
    history: contactHistory(rt.store, id),
    threads: contactThreads(rt.store, id),
  };
}

function requireDetail(rt: Runtime, id: number): ContactDetail {
  const detail = getContactDetail(rt, id);
  if (!detail) throw new ApiHttpError(404, 'not_found', 'That contact does not exist.');
  return detail;
}

/** A consent record from the app: a real date not in the future, a method and where the proof is. */
export function consentFromBody(rt: Runtime, body: ConsentInputBody): ConsentInput {
  const parsed = Date.parse(body.at);
  if (!Number.isFinite(parsed)) throw new ApiHttpError(400, 'bad_request', 'Please give the date they agreed.', { 'consent.at': 'Please give a date.' });
  const now = rt.now();
  // "Today" chosen in the morning arrives as today at noon: still today in the company's time
  // zone, so it is recorded as now rather than refused as the future.
  const today = localDay(now, rt.cfg.schedule.timezone);
  const at = parsed > now.getTime() && localDay(new Date(parsed), rt.cfg.schedule.timezone) === today ? now.getTime() : parsed;
  if (at > now.getTime() + 60_000) {
    throw new ApiHttpError(400, 'bad_request', 'The date they agreed cannot be in the future.', { 'consent.at': 'This date is in the future.' });
  }
  if (!body.proof.trim()) throw new ApiHttpError(400, 'bad_request', 'Please say where the proof is kept.', { 'consent.proof': 'Please say where the proof is kept.' });
  return {
    status: 'granted',
    method: body.method,
    consentedAt: new Date(at).toISOString(),
    proof: body.proof.trim(),
    where: body.where?.trim() || null,
    wording: body.wording?.trim() || null,
    noticeVersion: body.noticeVersion?.trim() || null,
    topics: [],
  };
}

function checkSegment(rt: Runtime, segment: string): void {
  if (!rt.cfg.segments.some((s) => s.id === segment)) {
    throw new ApiHttpError(400, 'bad_request', 'Please pick one of your groups.', { segment: 'Please pick one of your groups.' });
  }
}

/** Throws ApiHttpError 409 for an address that is already a contact or is on Do not email. */
export function addContact(rt: Runtime, input: ContactInput, actor: string): ContactDetail {
  const email = normalizeEmail(input.email);
  if (!isEmail(email)) throw new ApiHttpError(400, 'bad_request', 'Please enter a valid email address.', { email: 'Please enter a valid email address.' });
  checkSegment(rt, input.segment);
  if (rt.store.getContactByEmail(email)) throw new ApiHttpError(409, 'conflict', 'This address is already in your contacts.', { email: 'Already in your contacts.' });
  // Someone who unsubscribed or asked to be removed is never brought back by hand.
  if (rt.store.isSuppressed(email)) {
    throw new ApiHttpError(409, 'conflict', 'This address is on the Do not email list, so it cannot be added again.', { email: 'On the Do not email list.' });
  }
  const consent: ConsentInput = input.consent ? consentFromBody(rt, input.consent) : { status: 'none' };
  const id = rt.store.tx(() => {
    const created = rt.store.upsertContact({
      email,
      name: input.name?.trim() || null,
      company: input.company?.trim() || null,
      role: input.role?.trim() || null,
      segment: input.segment,
      country: input.country?.trim() || null,
      source: input.source?.trim() || 'Added in the app',
      lastActivityAt: null,
    });
    rt.store.setConsent(created.id, consent);
    rt.store.audit(actor, 'contact.add', null, { contactId: created.id, canEmail: consent.status === 'granted' });
    return created.id;
  });
  return requireDetail(rt, id);
}

export function updateContact(rt: Runtime, id: number, patch: ContactPatch, actor: string): ContactDetail {
  const current = rt.store.getContact(id);
  if (!current) throw new ApiHttpError(404, 'not_found', 'That contact does not exist.');
  if (patch.segment !== undefined) checkSegment(rt, patch.segment);
  const consent = patch.consent ? consentFromBody(rt, patch.consent) : null;
  const value = (v: string | null | undefined, old: string | null): string | null => (v === undefined ? old : v?.trim() || null);
  const result = rt.store.tx(() => {
    rt.store.db
      .prepare('UPDATE contacts SET name = ?, company = ?, role = ?, segment = ?, country = ?, updated_at = ? WHERE id = ?')
      .run(
        value(patch.name, current.name),
        value(patch.company, current.company),
        value(patch.role, current.role),
        patch.segment ?? current.segment,
        value(patch.country, current.country),
        rt.now().toISOString(),
        id,
      );
    const outcome = consent ? rt.store.setConsent(id, consent) : null;
    rt.store.audit(actor, 'contact.edit', null, { contactId: id, consent: consent !== null });
    return outcome;
  });
  if (result === 'kept_withdrawn') {
    throw new ApiHttpError(409, 'conflict', 'They withdrew their agreement earlier. A new agreement must be dated after that.', {
      'consent.at': 'Must be after they withdrew.',
    });
  }
  return requireDetail(rt, id);
}

export function markDoNotEmail(rt: Runtime, contactId: number, note: string | null, actor: string): ContactDetail {
  const contact = rt.store.getContact(contactId);
  if (!contact) throw new ApiHttpError(404, 'not_found', 'That contact does not exist.');
  rt.store.tx(() => {
    const added = rt.store.suppress({ email: contact.email }, 'manual', note?.trim() || null, actor);
    // A person on the list no longer agrees to emails either.
    rt.store.withdrawConsent(contactId, 'manual');
    if (added) rt.store.audit(actor, 'suppression.add', null, { reason: 'manual', contactId });
  });
  return requireDetail(rt, contactId);
}
