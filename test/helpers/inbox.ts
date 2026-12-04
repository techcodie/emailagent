/** Fixtures for the inbox tests: a sent weekly email, a contact, raw replies and a memory mailbox. */
import type { FastifyInstance } from 'fastify';
import { setMailboxFactory } from '../../src/inbox/service.js';
import { MemoryMailbox } from '../../src/inbox/memory-mailbox.js';
import type { LlmClient } from '../../src/llm/client.js';
import { loadConfig } from '../../src/config.js';
import { createRuntime, type Runtime } from '../../src/runtime.js';
import { MemoryTransport, createTransport } from '../../src/send/transport.js';
import type { NewCampaign } from '../../src/types.js';
import { buildServer, serverDepsFromRuntime } from '../../src/web/server.js';
import { memoryStore, testEnv } from './config.js';

export const CAMPAIGN_MESSAGE_ID = 'weekly-1-meera@mail.example.com';
export const NOW = new Date('2026-12-08T09:00:00.000Z');

export interface InboxSetup {
  rt: Runtime;
  app: FastifyInstance;
  transport: MemoryTransport;
  mailbox: MemoryMailbox;
  campaignId: number;
  meera: number;
  ravi: number;
}

export function campaignInput(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'sent',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour',
    paragraphs: ['Our fabric library now has 1,200 swatches.', 'Search by colour or weave.', 'Have a look.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [
      { id: 'f1', fact: 'The fabric library has 1,200 swatches.', quote: 'Browse 1,200 swatches in our fabric library' },
      { id: 'f2', fact: 'Swatches can be searched by colour.', quote: 'Search swatches by colour or weave' },
    ],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '' },
    writer: 'offline-template',
    ...overrides,
  };
}

export function inboxSetup(opts: { env?: Record<string, string>; llm?: LlmClient | null; now?: Date; fileTransport?: boolean } = {}): InboxSetup {
  const cfg = loadConfig(
    testEnv({ IMAP_HOST: 'imap.example.com', IMAP_USER: 'hello@mail.example.com', IMAP_PASSWORD: 'made-up-password', ...opts.env }),
  );
  const transport = new MemoryTransport();
  const clock = opts.now ?? NOW;
  const rt = createRuntime({ cfg, store: memoryStore(), transport: opts.fileTransport ? createTransport(cfg) : transport, llm: opts.llm ?? null, now: () => clock });
  const mailbox = new MemoryMailbox();
  setMailboxFactory(() => mailbox);
  const store = rt.store;
  const { id: meera } = store.upsertContact({ email: 'meera@example.net', name: 'Meera Nair', segment: 'fashion' });
  store.setConsent(meera, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
  const { id: ravi } = store.upsertContact({ email: 'ravi@example.org', name: 'Ravi Kumar', segment: 'fashion' });
  store.setConsent(ravi, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
  const campaign = store.createCampaign(campaignInput());
  store.insertRecipients(campaign.id, [
    { contactId: meera, email: 'meera@example.net', firstName: 'Meera', consentAt: null, wave: 1 },
    { contactId: ravi, email: 'ravi@example.org', firstName: 'Ravi', consentAt: null, wave: 1 },
  ]);
  store.markSent(campaign.id, meera, CAMPAIGN_MESSAGE_ID, '2026-12-07');
  store.markSent(campaign.id, ravi, 'weekly-1-ravi@mail.example.com', '2026-12-07');
  const app = buildServer(serverDepsFromRuntime(rt));
  return { rt, app, transport, mailbox, campaignId: campaign.id, meera, ravi };
}

let counter = 0;

/** A plain reply. `headers` adds or replaces header lines. */
export function rawReply(opts: {
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  inReplyTo?: string | null;
  references?: string[];
  messageId?: string;
  headers?: Record<string, string>;
  date?: string;
}): string {
  counter += 1;
  const id = opts.messageId ?? `reply-${counter}-${Date.now()}@example.net`;
  const lines = [
    `From: ${opts.from ?? 'Meera Nair <meera@example.net>'}`,
    'To: Example Platform <hello@mail.example.com>',
    `Subject: ${opts.subject ?? 'Re: Find any fabric in seconds'}`,
    `Date: ${opts.date ?? 'Tue, 08 Dec 2026 08:30:00 +0000'}`,
    `Message-ID: <${id}>`,
  ];
  const inReplyTo = opts.inReplyTo === undefined ? CAMPAIGN_MESSAGE_ID : opts.inReplyTo;
  if (inReplyTo) lines.push(`In-Reply-To: <${inReplyTo}>`);
  const refs = opts.references ?? (inReplyTo ? [inReplyTo] : []);
  if (refs.length) lines.push(`References: ${refs.map((r) => `<${r}>`).join(' ')}`);
  for (const [k, v] of Object.entries(opts.headers ?? {})) lines.push(`${k}: ${v}`);
  lines.push('MIME-Version: 1.0');
  if (opts.html && opts.text) {
    lines.push('Content-Type: multipart/alternative; boundary="b1"', '', '--b1', 'Content-Type: text/plain; charset=utf-8', '', opts.text, '--b1', 'Content-Type: text/html; charset=utf-8', '', opts.html, '--b1--', '');
  } else if (opts.html) {
    lines.push('Content-Type: text/html; charset=utf-8', '', opts.html, '');
  } else {
    lines.push('Content-Type: text/plain; charset=utf-8', '', opts.text ?? 'Sounds good, tell me more about the fabric library?', '');
  }
  return lines.join('\r\n');
}

/** A delivery status notification (RFC 3464) about one of our emails. */
export function rawBounce(opts: { recipient: string; status: string; action?: string; originalMessageId: string }): string {
  counter += 1;
  return [
    'From: Mail Delivery System <MAILER-DAEMON@mail.example.com>',
    'To: hello@mail.example.com',
    'Subject: Undelivered Mail Returned to Sender',
    'Date: Tue, 08 Dec 2026 08:40:00 +0000',
    `Message-ID: <dsn-${counter}@mail.example.com>`,
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; report-type=delivery-status; boundary="r1"',
    '',
    '--r1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Your message could not be delivered.',
    '--r1',
    'Content-Type: message/delivery-status',
    '',
    'Reporting-MTA: dns; mail.example.com',
    '',
    `Final-Recipient: rfc822; ${opts.recipient}`,
    `Action: ${opts.action ?? 'failed'}`,
    `Status: ${opts.status}`,
    `Diagnostic-Code: smtp; 550 ${opts.status} user unknown`,
    '',
    '--r1',
    'Content-Type: text/rfc822-headers',
    '',
    'From: Example Platform <hello@mail.example.com>',
    `To: ${opts.recipient}`,
    'Subject: Find any fabric in seconds',
    `Message-ID: <${opts.originalMessageId}>`,
    '',
    '--r1--',
    '',
  ].join('\r\n');
}
