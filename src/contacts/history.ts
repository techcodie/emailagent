/**
 * One person's story, newest first: when they were added, consent, every weekly email, what they
 * did with it, replies both ways and the "do not email" list. Built from the tables that already
 * record each of these, so nothing is stored twice.
 */
import type { ContactHistoryItem, ContactHistoryKind, ThreadListItem } from '../api/contract.js';
import type { Store } from '../db/store.js';

type Row = Record<string, unknown>;

const EVENT_KIND: Record<string, { kind: ContactHistoryKind; title: string } | undefined> = {
  delivery: { kind: 'delivered', title: 'Email delivered' },
  click: { kind: 'clicked', title: 'Clicked the link' },
  hard_bounce: { kind: 'bounced', title: 'Email bounced: the address does not work' },
  soft_bounce: { kind: 'bounced', title: 'Email bounced for now (mailbox full or busy)' },
  complaint: { kind: 'complained', title: 'Marked the email as spam' },
  unsubscribe: { kind: 'unsubscribed', title: 'Unsubscribed' },
};

const DNE_REASON: Record<string, string> = {
  unsubscribed: 'They unsubscribed',
  hard_bounce: 'Their address bounced',
  complaint: 'They marked an email as spam',
  manual: 'Added by a team member',
  remove_me_reply: 'They asked by reply to stop emails',
  erased: 'Their details were erased',
};

export function doNotEmailReason(reason: string): string {
  return DNE_REASON[reason] ?? 'On the Do not email list';
}

function item(kind: ContactHistoryKind, title: string, at: unknown, href: string | null = null): ContactHistoryItem | null {
  return typeof at === 'string' && at ? { kind, title, at, href } : null;
}

export function contactHistory(store: Store, contactId: number): ContactHistoryItem[] {
  const contact = store.db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId) as Row | undefined;
  if (!contact) return [];
  const out: Array<ContactHistoryItem | null> = [];
  const imported = typeof contact.source === 'string' && /import|csv/i.test(contact.source);
  out.push(item(imported ? 'imported' : 'added', imported ? 'Imported from a spreadsheet' : 'Added to contacts', contact.created_at));

  const consent = store.db.prepare('SELECT * FROM consents WHERE contact_id = ?').get(contactId) as Row | undefined;
  if (consent?.consented_at) out.push(item('consent_given', 'Agreed to get these emails', consent.consented_at));
  if (consent?.withdrawn_at) out.push(item('consent_withdrawn', 'Withdrew their agreement', consent.withdrawn_at));

  const sends = store.db
    .prepare(
      `SELECT r.campaign_id, r.sent_at, c.subject FROM recipients r JOIN campaigns c ON c.id = r.campaign_id
       WHERE r.contact_id = ? AND r.status = 'sent' ORDER BY r.sent_at`,
    )
    .all(contactId) as Row[];
  for (const s of sends) out.push(item('emailed', `Sent "${String(s.subject)}"`, s.sent_at, `/emails/${Number(s.campaign_id)}`));

  const events = store.db.prepare('SELECT type, campaign_id, created_at FROM email_events WHERE contact_id = ? ORDER BY id').all(contactId) as Row[];
  for (const e of events) {
    const known = EVENT_KIND[String(e.type)];
    if (known) out.push(item(known.kind, known.title, e.created_at, e.campaign_id === null ? null : `/emails/${Number(e.campaign_id)}`));
  }

  const messages = store.db
    .prepare(
      `SELECT m.direction, m.kind, m.sent_at, m.thread_id, m.label FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id
       WHERE t.contact_id = ? AND m.kind IN ('reply') ORDER BY m.sent_at`,
    )
    .all(contactId) as Row[];
  for (const m of messages) {
    const href = `/inbox/${Number(m.thread_id)}`;
    if (m.direction === 'in') out.push(item('replied', 'Replied to an email', m.sent_at, href));
    else out.push(item('reply_sent', 'We answered their reply', m.sent_at, href));
  }

  const dne = store.db.prepare('SELECT reason, created_at FROM suppressions WHERE email_hash = ?').get(String(contact.email_hash)) as Row | undefined;
  if (dne) out.push(item('do_not_email', `${doNotEmailReason(String(dne.reason))}. Added to Do not email`, dne.created_at));

  return out
    .filter((x): x is ContactHistoryItem => x !== null)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Their conversations, newest first (the inbox owns these rows; this only reads them). */
export function contactThreads(store: Store, contactId: number): ThreadListItem[] {
  const rows = store.db
    .prepare(
      `SELECT t.*, c.name AS contact_name,
         (SELECT COUNT(*) FROM mail_messages m WHERE m.thread_id = t.id) AS message_count,
         (SELECT m.text_body FROM mail_messages m WHERE m.thread_id = t.id ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) AS snippet,
         EXISTS (SELECT 1 FROM suppressions s WHERE s.email_hash = c.email_hash) AS dne
       FROM mail_threads t LEFT JOIN contacts c ON c.id = t.contact_id
       WHERE t.contact_id = ? ORDER BY t.last_message_at DESC LIMIT 20`,
    )
    .all(contactId) as Row[];
  return rows.map((r) => ({
    id: Number(r.id),
    contactId: r.contact_id === null ? null : Number(r.contact_id),
    contactName: typeof r.contact_name === 'string' ? r.contact_name : null,
    contactEmail: String(r.contact_email),
    subject: String(r.subject),
    snippet: String(r.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
    label: (r.label ?? null) as ThreadListItem['label'],
    summary: typeof r.summary === 'string' ? r.summary : null,
    unread: Number(r.unread) === 1,
    needsReply: Number(r.needs_reply) === 1,
    done: Number(r.done) === 1,
    doNotEmail: Number(r.dne) === 1,
    messageCount: Number(r.message_count),
    lastMessageAt: String(r.last_message_at),
    emailId: r.campaign_id === null ? null : Number(r.campaign_id),
  }));
}
