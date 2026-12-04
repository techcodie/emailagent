/** The optional daily summary email: off by default, once a day at the chosen time, only with news. */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createRuntime, type Runtime } from '../src/runtime.js';
import { MemoryTransport } from '../src/send/transport.js';
import { writeSettings } from '../src/settings/store.js';
import { runDailySummary } from '../src/summary/daily.js';
import { publishUpdate } from '../src/updates/publish.js';
import { memoryStore, testEnv } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

function setup(clock: { now: Date }): { rt: Runtime; transport: MemoryTransport } {
  const transport = new MemoryTransport();
  const rt = createRuntime({
    cfg: loadConfig(testEnv({ REPORT_EMAILS: 'boss@example.com' })),
    store: memoryStore(),
    transport,
    llm: null,
    env: {},
    now: () => clock.now,
  });
  return { rt, transport };
}

describe('daily summary', () => {
  it('is off by default', async () => {
    const clock = { now: new Date('2026-12-07T13:00:00.000Z') };
    const { rt, transport } = setup(clock);
    publishUpdate(rt.store, { kind: 'email.drafted', tone: 'neutral', title: 'Draft written', at: '2026-12-07T05:00:00.000Z' });
    expect(await runDailySummary(rt)).toBe('off');
    expect(transport.sent).toHaveLength(0);
  });

  it('sends once a day after the chosen time, with the updates and links into the app', async () => {
    // 17:30 IST: before the 18:00 summary.
    const clock = { now: new Date('2026-12-07T12:00:00.000Z') };
    const { rt, transport } = setup(clock);
    writeSettings(rt.store, rt.cfg.tokenSecret, { NOTIFY_DAILY_SUMMARY: 'true', NOTIFY_DAILY_TIME: '18:00' }, 'test');
    publishUpdate(rt.store, { kind: 'email.approved', tone: 'good', title: 'Approved by Anil', href: '/emails/3', at: '2026-12-07T06:00:00.000Z' });
    publishUpdate(rt.store, { kind: 'reply.received', tone: 'good', title: 'Reply from Meera', href: '/inbox/4', label: 'interested', at: '2026-12-07T07:00:00.000Z' });
    publishUpdate(rt.store, { kind: 'email.drafted', tone: 'neutral', title: 'Too old to include', at: '2026-12-05T07:00:00.000Z' });
    expect(await runDailySummary(rt)).toBe('not_due');

    clock.now = new Date('2026-12-07T12:35:00.000Z'); // 18:05 IST
    expect(await runDailySummary(rt)).toBe('sent');
    expect(transport.sent).toHaveLength(1);
    const mail = transport.sent[0];
    expect(mail?.to).toBe('boss@example.com');
    expect(mail?.subject).toBe('Example Platform: your day in 2 updates');
    expect(mail?.text).toContain('Approved by Anil');
    expect(mail?.text).toContain('https://agent.example.com/inbox/4');
    expect(mail?.text).not.toContain('Too old to include');
    const update = rt.store.db.prepare("SELECT title FROM updates WHERE kind = 'summary.sent'").get() as { title: string } | undefined;
    expect(update?.title).toBe('Daily summary emailed');

    clock.now = new Date('2026-12-07T15:00:00.000Z'); // 20:30 IST, same day
    expect(await runDailySummary(rt)).toBe('already_sent');
    expect(transport.sent).toHaveLength(1);
  });

  it('skips a day without news', async () => {
    const clock = { now: new Date('2026-12-07T13:00:00.000Z') };
    const { rt, transport } = setup(clock);
    writeSettings(rt.store, rt.cfg.tokenSecret, { NOTIFY_DAILY_SUMMARY: 'true' }, 'test');
    expect(await runDailySummary(rt)).toBe('nothing_new');
    expect(transport.sent).toHaveLength(0);
  });
});
