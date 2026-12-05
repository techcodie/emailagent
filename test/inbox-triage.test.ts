import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LlmClient, LlmJsonRequest, LlmJsonResponse } from '../src/llm/client.js';
import { LlmError } from '../src/llm/client.js';
import { checkMailboxNow, getThread, setMailboxFactory, suggestReply } from '../src/inbox/service.js';
import { answerProblem } from '../src/inbox/triage.js';
import { inboxSetup, rawReply } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => setMailboxFactory(null));

/** Answers each call with the next scripted reply and keeps every request. */
class ScriptedLlm implements LlmClient {
  readonly name = 'scripted';
  readonly requests: Array<LlmJsonRequest<unknown>> = [];
  constructor(private readonly replies: Array<Record<string, unknown> | Error>) {}
  async json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> {
    this.requests.push(req as LlmJsonRequest<unknown>);
    const next = this.replies.shift();
    if (!next) throw new Error('no scripted reply left');
    if (next instanceof Error) throw next;
    return { data: req.schema.parse(next), usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'claude-opus-5-5' };
  }
}

const claudeEnv = { LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant-made-up-key' };

function answer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'question',
    summary: 'Asks how many swatches the fabric library has.',
    needsReply: true,
    answer: 'Our fabric library has 1,200 swatches, and you can search them by colour.',
    usedFactIds: ['c1-f1', 'c1-f2'],
    unsure: false,
    unsureNote: null,
    ...overrides,
  };
}

describe('a reply that only looks like a request to stop', () => {
  it('asks a person when Claude reads it differently, and stops no one', async () => {
    const llm = new ScriptedLlm([answer({ label: 'interested', summary: 'Wants more weekly emails.', answer: 'Thank you, glad you enjoy them.', usedFactIds: [] })]);
    const { rt, mailbox, meera } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'Please never unsubscribe me! Actually, stop emailing me on Sundays only.' }), new Date());
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(false);
    expect(rt.store.getConsent(meera)?.status).toBe('granted');
    const thread = rt.store.db.prepare('SELECT label, summary, needs_reply FROM mail_threads').get() as { label: string; summary: string; needs_reply: number };
    expect(thread).toMatchObject({ label: 'interested', needs_reply: 1 });
    expect(thread.summary).toMatch(/^May be asking to stop emails/);
    const update = rt.store.db.prepare("SELECT title, tone FROM updates WHERE kind = 'reply.received'").get() as { title: string; tone: string };
    expect(update).toEqual({ title: 'Reply from Meera: may be asking to stop emails', tone: 'attention' });
  });

  it('stops at once when Claude agrees', async () => {
    const llm = new ScriptedLlm([answer({ label: 'unsubscribe_request', summary: 'Asks to stop.', needsReply: false, answer: '', usedFactIds: [] })]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'Please stop emailing me.' }), new Date());
    await checkMailboxNow(rt);
    expect(rt.store.isSuppressed('meera@example.net')).toBe(true);
  });
});

describe('Claude reads a reply', () => {
  it('stores the label, summary and suggestion with the facts it used', async () => {
    const llm = new ScriptedLlm([answer()]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'How many swatches do you have? Thanks, Meera Nair (meera@example.net, +91 98200 12345)' }));
    const result = await checkMailboxNow(rt);
    expect(result.newThreads).toBe(1);
    const page = rt.store.db.prepare('SELECT id FROM mail_threads').get() as { id: number };
    const thread = getThread(rt, page.id, { markRead: false });
    expect(thread?.thread.label).toBe('question');
    expect(thread?.thread.summary).toBe('Asks how many swatches the fabric library has.');
    expect(thread?.suggestion?.by).toBe('claude');
    expect(thread?.suggestion?.usedFacts.map((f) => f.quote)).toContain('Browse 1,200 swatches in our fabric library');
    expect(thread?.messages.map((m) => m.kind)).toEqual(['campaign', 'reply']);
    const call = rt.store.db.prepare("SELECT step FROM llm_calls WHERE step = 'triage'").get();
    expect(call).toBeTruthy();
  });

  it('never shows Claude the contact: no name, address or phone in the prompt', async () => {
    const llm = new ScriptedLlm([answer()]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'Hi, Meera Nair here. Mail me at meera@example.net or call +91 98200 12345. How many swatches?' }));
    await checkMailboxNow(rt);
    const prompt = `${llm.requests[0]?.system}\n${llm.requests[0]?.user}`;
    expect(prompt).not.toMatch(/Meera|Nair|meera@example\.net|98200/);
    expect(prompt).toContain('<incoming_email>');
  });

  it('replaces an answer with an invented price by the safe template', async () => {
    const llm = new ScriptedLlm([answer({ answer: 'It costs ₹4,999 a month, with 20% off this week.' })]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'What does it cost?' }));
    await checkMailboxNow(rt);
    const id = (rt.store.db.prepare('SELECT id FROM mail_threads').get() as { id: number }).id;
    const s = getThread(rt, id, { markRead: false })?.suggestion;
    expect(s?.by).toBe('template');
    expect(s?.text).toMatch(/check and come back/);
    expect(s?.note).toMatch(/4,999|not on your website/);
  });

  it('keeps Claude’s note when it was unsure', async () => {
    const llm = new ScriptedLlm([answer({ answer: "I'll check and come back to you about delivery.", usedFactIds: [], unsure: true, unsureNote: 'The website does not say how long delivery takes.' })]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'How long does delivery take?' }));
    await checkMailboxNow(rt);
    const id = (rt.store.db.prepare('SELECT id FROM mail_threads').get() as { id: number }).id;
    const s = getThread(rt, id, { markRead: false })?.suggestion;
    expect(s?.by).toBe('claude');
    expect(s?.note).toBe('The website does not say how long delivery takes.');
  });

  it('falls back to the rules when Claude fails, and says so once a day', async () => {
    const llm = new ScriptedLlm([new LlmError('api', 'overloaded'), new LlmError('api', 'overloaded')]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'Sounds good, tell me more' }));
    mailbox.deliver(rawReply({ from: 'Ravi Kumar <ravi@example.org>', inReplyTo: 'weekly-1-ravi@mail.example.com', text: 'Interested!' }));
    await checkMailboxNow(rt);
    const labels = rt.store.db.prepare('SELECT label FROM mail_threads ORDER BY id').all() as Array<{ label: string }>;
    expect(labels.map((l) => l.label)).toEqual(['interested', 'interested']);
    const failing = rt.store.db.prepare("SELECT COUNT(*) AS n FROM updates WHERE kind = 'claude.failing'").get() as { n: number };
    expect(failing.n).toBe(1);
    // Home's health card and Settings show it too, and a good call later clears it.
    expect(rt.store.getMeta('claude_status')).toBe('failing');
    expect(rt.store.getMeta('claude_last_error')).toMatch(/Claude could not read a reply/);
  });

  it('sets Claude back to working after a good call', async () => {
    const llm = new ScriptedLlm([answer()]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    rt.store.setMeta('claude_status', 'failing');
    mailbox.deliver(rawReply({ text: 'How many swatches do you have?' }));
    await checkMailboxNow(rt);
    expect(rt.store.getMeta('claude_status')).toBe('ok');
  });

  it('"Suggest again" asks Claude afresh for the newest reply', async () => {
    const llm = new ScriptedLlm([answer(), answer({ answer: 'You can search the 1,200 swatches by colour.' })]);
    const { rt, mailbox } = inboxSetup({ env: claudeEnv, llm });
    mailbox.deliver(rawReply({ text: 'How many swatches do you have?' }));
    await checkMailboxNow(rt);
    const id = (rt.store.db.prepare('SELECT id FROM mail_threads').get() as { id: number }).id;
    const again = await suggestReply(rt, id, 'app (Anil)');
    expect(again.suggestion).toMatchObject({ by: 'claude', text: 'You can search the 1,200 swatches by colour.' });
    expect(llm.requests).toHaveLength(2);
  });

  it('checks links and numbers against the facts', () => {
    const { rt } = inboxSetup();
    const facts = [{ id: 'a', fact: 'Opens in March.', quote: 'Opening 12 March', url: 'https://www.example.com/x' }];
    expect(answerProblem('See https://www.example.com/fabrics for more.', [], rt.cfg)).toBeNull();
    expect(answerProblem('See https://other.example.org/deal for more.', [], rt.cfg)).toMatch(/another website/);
    expect(answerProblem('It opens on 12 March.', facts, rt.cfg)).toBeNull();
    expect(answerProblem('It opens on 14 March.', facts, rt.cfg)).toMatch(/14/);
    expect(answerProblem('It opens in April.', facts, rt.cfg)).toMatch(/April/);
    expect(answerProblem('Please pay the booking amount at paytm-secure.in/pay', [], rt.cfg)).toMatch(/another website/);
    expect(answerProblem('Send the documents to billing@rangmanch-payments.in', [], rt.cfg)).toMatch(/email address/);
    expect(answerProblem('Call us on +91 98765 43210.', [], rt.cfg)).toMatch(/phone number/);
    expect(answerProblem('Have a look at www.example.com/fabrics, e.g. the silk range.', [], rt.cfg)).toBeNull();
    expect(answerProblem(`Write to ${rt.cfg.platform.privacyEmail} about your data.`, [], rt.cfg)).toBeNull();
  });
});
