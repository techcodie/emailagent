/**
 * Delivery reports that arrive in the mailbox (SMTP mode; SES reports come by webhook). A
 * permanent failure puts the address on Do not email and records a hard bounce, which the send
 * worker counts towards the automatic pause, exactly like a bounce reported by SES.
 */
import type { Store } from '../db/store.js';
import { bareMessageId } from '../send/transport.js';
import { normalizeEmail } from '../util/crypto.js';
import { log } from '../util/log.js';

export interface DeliveryReport {
  /** "5.1.1" */
  status: string;
  action: string;
  recipient: string | null;
  /** Message-IDs found in the returned headers. */
  messageIds: string[];
}

export function readDeliveryReport(reportText: string): DeliveryReport | null {
  const status = /^Status:\s*([245]\.\d{1,3}\.\d{1,3})/im.exec(reportText)?.[1] ?? null;
  const action = /^Action:\s*([a-z]+)/im.exec(reportText)?.[1]?.toLowerCase() ?? null;
  if (!status || !action) return null;
  const recipientLine = /^(?:Final|Original)-Recipient:\s*(?:rfc822;)?\s*<?([^\s<>;]+@[^\s<>;]+)>?/im.exec(reportText)?.[1] ?? null;
  const ids = [...reportText.matchAll(/^Message-ID:\s*(<[^<>\s]+>)/gim)].map((m) => bareMessageId(m[1] ?? '')).filter(Boolean);
  return { status, action, recipient: recipientLine ? normalizeEmail(recipientLine) : null, messageIds: [...new Set(ids)] };
}

export type BounceOutcome = 'hard' | 'soft' | 'ignored';

interface SentMatch {
  email: string;
  contactId: number | null;
  campaignId: number | null;
}

/**
 * What we sent that the report returns: a weekly email or a reply from the Inbox, found by the
 * Message-ID in the returned headers. Anyone can write a "could not deliver" email that names a
 * customer's address, and acting on it would stop emailing them for good, so a report without
 * one of our Message-IDs is not trusted. (SES reports differ: they come signed, by webhook.)
 */
function findSent(store: Store, messageIds: readonly string[]): SentMatch | null {
  for (const id of messageIds) {
    const r = store.findRecipientByMessageId(id);
    if (r) return { email: r.email, contactId: r.contactId, campaignId: r.campaignId };
  }
  for (const id of messageIds) {
    const row = store.db
      .prepare("SELECT t.contact_email AS email, t.contact_id AS contactId FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id WHERE m.direction = 'out' AND m.message_id = ? LIMIT 1")
      .get(id) as { email: string; contactId: number | null } | undefined;
    if (row) return { email: row.email, contactId: row.contactId, campaignId: null };
  }
  return null;
}

/** Records the report against what we sent. Never shown as a thread. */
export function applyDeliveryReport(store: Store, report: DeliveryReport, actor = 'inbox'): BounceOutcome {
  const sent = findSent(store, report.messageIds);
  if (!sent) {
    log.info('delivery report ignored: it returns none of our Message-IDs');
    return 'ignored';
  }
  const email = sent.email;
  const permanent = report.status.startsWith('5.') && report.action === 'failed';
  const detail = `Delivery report ${report.status}`;
  const campaignId = sent.campaignId;
  const contactId = sent.contactId;
  if (!permanent) {
    if (report.status.startsWith('4.')) store.addEvent({ campaignId, contactId, email, type: 'soft_bounce', detail });
    return report.status.startsWith('4.') ? 'soft' : 'ignored';
  }
  store.tx(() => {
    store.addEvent({ campaignId, contactId, email, type: 'hard_bounce', detail });
    const added = store.suppress({ email }, 'hard_bounce', detail, 'inbox');
    if (added) store.audit(actor, 'suppression.add', campaignId, { contactId, reason: 'hard_bounce' });
  });
  return 'hard';
}
