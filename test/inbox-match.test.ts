import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { matchIncoming } from '../src/inbox/match.js';
import { setMailboxFactory } from '../src/inbox/service.js';
import { createThread, insertMessage } from '../src/inbox/threads.js';
import { CAMPAIGN_MESSAGE_ID, inboxSetup } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => setMailboxFactory(null));

describe('which incoming mail belongs to this work', () => {
  it('matches In-Reply-To against the weekly email we sent', () => {
    const { rt, meera } = inboxSetup();
    const m = matchIncoming(rt.store, { refs: [CAMPAIGN_MESSAGE_ID], fromEmail: 'someone-else@example.com' });
    expect(m?.kind).toBe('campaign');
    if (m?.kind === 'campaign') expect(m.recipient.contactId).toBe(meera);
  });

  it('matches References against a stored message of a thread', () => {
    const { rt, meera } = inboxSetup();
    const threadId = createThread(rt.store, { contactId: meera, contactEmail: 'meera@example.net', campaignId: null, subject: 'Hi', at: '2026-12-08T08:00:00Z' });
    insertMessage(rt.store, {
      threadId, direction: 'out', kind: 'reply', messageId: 'our-reply@mail.example.com', inReplyTo: null, refs: [], fromEmail: 'hello@mail.example.com',
      fromName: null, to: ['meera@example.net'], subject: 'Re: Hi', text: 'Hello', htmlSafe: null, hasRemoteImages: false, label: null, summary: null,
      triageBy: null, sentBy: 'Anil', sentAt: '2026-12-08T08:00:00Z',
    });
    const m = matchIncoming(rt.store, { refs: ['unknown@x', 'our-reply@mail.example.com'], fromEmail: 'meera@example.net' });
    expect(m).toMatchObject({ kind: 'thread', threadId });
  });

  it('keeps mail from a known contact without a match', () => {
    const { rt, ravi } = inboxSetup();
    const m = matchIncoming(rt.store, { refs: ['unknown@x'], fromEmail: 'ravi@example.org' });
    expect(m?.kind).toBe('contact');
    if (m?.kind === 'contact') expect(m.contact.id).toBe(ravi);
  });

  it('drops mail from unknown senders', () => {
    const { rt } = inboxSetup();
    expect(matchIncoming(rt.store, { refs: ['unknown@x'], fromEmail: 'newsletter@shop.example.com' })).toBeNull();
    expect(matchIncoming(rt.store, { refs: [], fromEmail: null })).toBeNull();
  });
});
