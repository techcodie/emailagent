import { describe, expect, it } from 'vitest';
import type { MailPreset, SettingsView, TeamView, TestResult } from '../src/api/contract.js';
import { parseSimpleCron, simpleCron } from '../src/settings/views.js';
import { MAIL_PRESETS } from '../src/setup/mail-presets.js';
import { scheduleSentence } from '../src/setup/steps.js';
import { addUser, browser, signedIn } from './helpers/app.js';
import { freshApp, OWNER } from './helpers/fresh-app.js';

const SMTP_PASSWORD = 'app-password-made-up-7k3q';

async function ownerBrowser(env: Record<string, string> = {}) {
  // Real sending needs a public https address for the unsubscribe links (a version 1 rule).
  const fresh = freshApp({ PUBLIC_BASE_URL: 'https://agent.example.com', ...env });
  const b = await browser(fresh.app);
  await b.post('/api/setup/owner', OWNER);
  return { ...fresh, b };
}

const emailInput = {
  mode: 'smtp',
  preset: 'zoho',
  fromName: 'Rangmanch',
  fromEmail: 'hello@example.com',
  replyTo: null,
  smtp: { host: 'smtp.example.com', port: 465, security: 'tls', username: 'hello@example.com', password: SMTP_PASSWORD },
  imap: { host: 'imap.example.com', port: 993, security: 'tls', username: '', sameAsSmtp: true },
};

describe('settings API', () => {
  it('never sends a saved password back, not even its last four characters', async () => {
    const { b, rt } = await ownerBrowser();
    const res = await b.post('/api/settings/email', emailInput, 'PUT');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(SMTP_PASSWORD);
    const view = res.json() as SettingsView;
    expect(view.email.smtp?.password).toEqual({ saved: true, endsWith: null, fromServer: false });
    expect(view.email.imap?.password.saved).toBe(true);
    expect(view.email.imap?.username).toBe('hello@example.com');
    const again = await b.get('/api/settings');
    expect(again.body).not.toContain(SMTP_PASSWORD);
    // Stored encrypted, and the running config uses it.
    const row = rt.store.db.prepare("SELECT value, secret FROM settings WHERE key = 'SMTP_PASSWORD'").get() as { value: string; secret: number };
    expect(row.secret).toBe(1);
    expect(row.value).not.toContain(SMTP_PASSWORD);
    expect(rt.cfg.mail.smtpUrl).toContain('smtps://');
    expect(rt.cfg.mail.imap?.host).toBe('imap.example.com');
  });

  it('keeps the saved password when the form leaves it out, and refuses private mail servers', async () => {
    const { b } = await ownerBrowser();
    await b.post('/api/settings/email', emailInput, 'PUT');
    const { password: _p, ...smtpWithout } = emailInput.smtp;
    const kept = await b.post('/api/settings/email', { ...emailInput, smtp: smtpWithout }, 'PUT');
    expect((kept.json() as SettingsView).email.smtp?.password.saved).toBe(true);
    const local = await b.post('/api/settings/email', { ...emailInput, smtp: { ...emailInput.smtp, host: '127.0.0.1' } }, 'PUT');
    expect(local.statusCode).toBe(400);
    expect(local.json()).toMatchObject({ error: { fields: { 'smtp.host': expect.stringMatching(/private/) } } });
  });

  it('shows fields set by the server as locked and does not overwrite them', async () => {
    const { b, rt } = await ownerBrowser({ PLATFORM_NAME: 'Set On Server Ltd' });
    const view = (await b.get('/api/settings')).json() as SettingsView;
    expect(view.company.lockedFields).toContain('companyName');
    await b.post('/api/settings/company', { ...view.company, companyName: 'Changed In App', segments: view.company.segments.map((s) => ({ id: s.id, label: s.label })) }, 'PUT');
    expect(rt.cfg.platform.name).toBe('Set On Server Ltd');
  });

  it('reloads the running config when the schedule and limits change', async () => {
    const { b, rt } = await ownerBrowser();
    const schedule = { timezone: 'Asia/Kolkata', draftDay: 'fri', draftTime: '09:15', sendDays: ['mon'], sendTime: '10:00', reportDay: 'sat', reportTime: '08:00', approvalHours: 24 };
    const res = await b.post('/api/settings/schedule', schedule, 'PUT');
    expect(res.statusCode).toBe(200);
    expect(rt.cfg.schedule.draftCron).toBe('15 9 * * 5');
    expect((res.json() as SettingsView).schedule).toMatchObject({ draftDay: 'fri', draftTime: '09:15', sendDays: ['mon'], advanced: { custom: false } });
    const limits = (res.json() as SettingsView).limits;
    const changed = await b.post('/api/settings/limits', { ...limits, lockedFields: undefined, dailySendCap: 150, hardBouncePausePercent: 3 }, 'PUT');
    expect(changed.statusCode).toBe(200);
    expect(rt.cfg.rules.dailySendCap).toBe(150);
    expect(rt.cfg.rules.hardBouncePauseRate).toBeCloseTo(0.03);
    const audit = rt.store.auditLog({ limit: 5 }).map((a) => a.action);
    expect(audit).toContain('settings.change');
  });

  it('lets only the owner change settings; a test send goes only to the team', async () => {
    const { app, b, rt, transport } = await ownerBrowser();
    await addUser(rt, 'viewer@example.com', 'viewer', 'Vani');
    const viewer = await signedIn(app, 'viewer@example.com');
    expect((await b.post('/api/settings/email', emailInput, 'PUT')).statusCode).toBe(200);
    expect(((await b.get('/api/settings')).json() as SettingsView).email.smtp?.username).toBe('hello@example.com');
    const seen = await viewer.get('/api/settings');
    expect(seen.statusCode).toBe(200);
    const redacted = seen.json() as SettingsView;
    expect(redacted.claude.key.endsWith).toBeNull();
    expect([redacted.email.smtp?.username ?? '', redacted.email.smtp?.host ?? '', redacted.email.imap?.username ?? '']).toEqual(['', '', '']);
    expect((await viewer.post('/api/settings/claude', { mode: 'offline' }, 'PUT')).statusCode).toBe(403);

    const outsider = await b.post('/api/settings/email/test-send', { to: 'stranger@example.net' });
    expect(outsider.statusCode).toBe(400);
    const ok = await b.post('/api/settings/email/test-send', {});
    expect((ok.json() as TestResult).ok).toBe(true);
    expect(transport.sent.at(-1)?.to).toBe(OWNER.email);
  });

  it('invites, edits and switches off team members but keeps one owner', async () => {
    const { b } = await ownerBrowser();
    const invited = await b.post('/api/team', { name: 'Meera', email: 'meera@example.com', role: 'approver', receivesApprovals: true });
    expect(invited.statusCode).toBe(200);
    const id = (invited.json() as { user: { id: number } }).user.id;
    const team = (await b.post(`/api/team/${id}`, { role: 'viewer' }, 'PATCH')).json() as TeamView;
    expect(team.users.find((u) => u.id === id)).toMatchObject({ role: 'viewer', receivesApprovals: false });
    const off = (await b.post(`/api/team/${id}`, {}, 'DELETE')).json() as TeamView;
    expect(off.users.find((u) => u.id === id)?.active).toBe(false);
    const me = off.users.find((u) => u.role === 'owner');
    expect((await b.post(`/api/team/${me?.id}`, { role: 'viewer' }, 'PATCH')).statusCode).toBe(409);
  });
});

describe('mail presets and schedule words', () => {
  it('has a preset for each provider with help, and the Gmail one explains app passwords', async () => {
    const { b } = await ownerBrowser();
    const presets = (await b.get('/api/settings/mail-presets')).json() as MailPreset[];
    expect(presets.map((p) => p.id)).toEqual(['gmail', 'zoho', 'microsoft365', 'ses', 'hostinger', 'godaddy', 'other']);
    for (const p of MAIL_PRESETS) expect(p.help.length).toBeGreaterThanOrEqual(2);
    const gmail = presets.find((p) => p.id === 'gmail');
    expect(gmail).toMatchObject({ needsAppPassword: true, smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' } });
    expect(gmail?.help.join(' ')).toMatch(/2-Step Verification/);
    expect(presets.find((p) => p.id === 'microsoft365')?.warning).toMatch(/IT person/);
    expect(presets.find((p) => p.id === 'ses')?.imap).toBeNull();
  });

  it('turns cron lines into days and times and back', () => {
    expect(parseSimpleCron('0 11 * * 2-4')).toEqual({ days: ['tue', 'wed', 'thu'], time: '11:00' });
    expect(parseSimpleCron('*/5 * * * *')).toBeNull();
    expect(simpleCron(['thu', 'tue'], '07:05')).toBe('5 7 * * 2,4');
    expect(scheduleSentence({ timezone: 'Asia/Kolkata', draftDay: 'mon', draftTime: '10:00', sendDays: ['tue', 'wed', 'thu'], sendTime: '11:00', reportDay: 'mon', reportTime: '09:00', approvalHours: 48 })).toBe(
      'Every Monday at 10:00 we write a draft. After your OK it goes out Tuesday to Thursday at 11:00.',
    );
  });
});
