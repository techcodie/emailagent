import { describe, expect, it } from 'vitest';
import type { ContactDetail, ContactsPage, FeatureView, SettingsView, UpdatesPage } from '../src/api/contract.js';
import { removeDemo, seedDemo } from '../src/demo/index.js';
import { browser } from './helpers/app.js';
import { freshApp, OWNER } from './helpers/fresh-app.js';

type Row = Record<string, unknown>;

describe('demo data', () => {
  it('fills every screen with invented data on reserved domains and forces file mode', async () => {
    const { app, rt } = freshApp();
    const b = await browser(app);
    await b.post('/api/setup/owner', OWNER);
    const { rows } = seedDemo(rt, 'test');
    rt.reload();
    expect(rows).toBeGreaterThan(100);
    expect(rt.demo).toBe(true);
    expect(rt.cfg.mail.transport).toBe('file');

    const contacts = (await b.get('/api/contacts')).json() as ContactsPage;
    expect(contacts.counts).toEqual({ all: 60, can_email: 44, kept_only: 12, do_not_email: 4 });
    const emails = rt.store.db.prepare('SELECT email FROM contacts').all() as Row[];
    expect(emails.every((r) => /@example\.(com|net|org)$/.test(String(r.email)))).toBe(true);

    const features = (await b.get('/api/features')).json() as FeatureView[];
    expect(features).toHaveLength(5);
    expect(features.every((f) => f.ready && f.images[0]?.url.startsWith('/demo/'))).toBe(true);

    const sent = rt.store.db.prepare("SELECT id FROM campaigns WHERE status = 'sent'").get() as Row;
    const stats = rt.store.campaignStats(Number(sent.id));
    expect(stats).toMatchObject({ sent: 44 });
    expect(rt.store.db.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE status = 'pending_approval'").get()).toEqual({ n: 1 });
    expect(rt.store.db.prepare('SELECT COUNT(*) AS n FROM mail_threads').get()).toEqual({ n: 8 });
    const labels = (rt.store.db.prepare('SELECT label FROM mail_threads').all() as Row[]).map((r) => r.label);
    expect(new Set(labels)).toEqual(new Set(['interested', 'question', 'wants_call', 'not_interested', 'unsubscribe_request', 'out_of_office', 'other']));

    const updates = (await b.get('/api/updates?limit=50')).json() as UpdatesPage;
    expect(updates.items.length).toBeGreaterThan(20);
    const first = contacts.items[0] as ContactsPage['items'][number];
    expect(((await b.get(`/api/contacts/${first.id}`)).json() as ContactDetail).history.length).toBeGreaterThan(0);
    expect(((await b.get('/api/settings')).json() as SettingsView).demo).toBe(true);

    expect(() => seedDemo(rt, 'test')).toThrow(/already loaded/);
  });

  it('removes exactly the demo rows and goes back to the company step', async () => {
    const { app, rt } = freshApp();
    const b = await browser(app);
    await b.post('/api/setup/owner', OWNER);
    const before = (t: string) => Number((rt.store.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as Row).n);
    const users = before('users');
    seedDemo(rt, 'test');
    rt.reload();
    const res = await b.post('/api/demo/remove');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ setup: { complete: false, nextStep: 'company' } });
    for (const t of ['contacts', 'consents', 'suppressions', 'campaigns', 'recipients', 'email_events', 'mail_threads', 'mail_messages', 'features', 'demo_rows', 'settings']) {
      expect(before(t), t).toBe(0);
    }
    expect(before('users')).toBe(users);
    expect(rt.demo).toBe(false);
    expect(rt.cfg.platform.name).toBe('Your company');
    expect(removeDemo(rt, 'test').removed).toBe(0);
  });

  it('refuses to load over real contacts', async () => {
    const { rt } = freshApp();
    rt.store.upsertContact({ email: 'real@example.com', segment: 'fashion' });
    expect(() => seedDemo(rt, 'test')).toThrow(/empty app/);
  });
});
