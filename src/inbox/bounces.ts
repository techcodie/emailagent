/**
 * Delivery reports that arrive in the mailbox (SMTP mode; SES reports come by webhook). A
 * permanent failure puts the address on Do not email and records a hard bounce, which the send
 * worker counts towards the automatic pause, exactly like a bounce reported by SES.
 */
import type { Store } from '../db/store.js';
import { bareMessageId } from '../send/transport.js';
import { normalizeEmail } from '../util/crypto.js';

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

/** Records the report against what we sent. Never shown as a thread. */
export function applyDeliveryReport(store: Store, report: DeliveryReport, actor = 'inbox'): BounceOutcome {
  const recipient = report.messageIds.map((id) => store.findRecipientByMessageId(id)).find((r) => r !== null) ?? null;
  const email = recipient?.email ?? report.recipient;
  if (!email) return 'ignored';
  const contact = recipient ? store.getContact(recipient.contactId) : store.getContactByEmail(email);
  // A report about someone we never emailed is not ours to act on.
  if (!recipient && !contact) return 'ignored';
  const permanent = report.status.startsWith('5.') && report.action === 'failed';
  const detail = `Delivery report ${report.status}`;
  const campaignId = recipient?.campaignId ?? null;
  const contactId = recipient?.contactId ?? contact?.id ?? null;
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
