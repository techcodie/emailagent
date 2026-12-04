import { describe, expect, it } from 'vitest';
import type { SessionInfo, SetupApproversResult, SetupState } from '../src/api/contract.js';
import { ensureSetupCode } from '../src/settings/first-run.js';
import { browser } from './helpers/app.js';
import { freshApp, OWNER } from './helpers/fresh-app.js';

const company = {
  companyName: 'Rangmanch Costumes',
  description: 'an online costume platform for film and fashion teams in India',
  website: 'www.example.com',
  legalName: 'Rangmanch Costumes Private Limited',
  postalAddress: '14 Example Lane, Mumbai 400053',
  privacyEmail: 'privacy@example.com',
  brandColour: '#b4236c',
  segments: [{ id: 'fashion', label: 'Fashion designers' }, { label: 'Film & OTT teams' }],
};

describe('setup wizard API', () => {
  it('creates the owner once, signs them in, and then refuses a second owner', async () => {
    const { app } = freshApp();
    const b = await browser(app);
    const session = (await b.get('/api/session')).json() as SessionInfo;
    expect(session.setup).toMatchObject({ needsOwner: true, nextStep: 'owner', needsSetupCode: false });

    const res = await b.post('/api/setup/owner', OWNER);
    expect(res.statusCode).toBe(200);
    const info = res.json() as SessionInfo;
    expect(info.user).toMatchObject({ email: OWNER.email, role: 'owner', receivesApprovals: true });
    expect(info.setup).toMatchObject({ needsOwner: false, complete: false, nextStep: 'company' });

    const again = await (await browser(app)).post('/api/setup/owner', { ...OWNER, email: 'other@example.com' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: 'setup_done' } });
  });

  it('asks for the setup code from another computer', async () => {
    const { app, rt } = freshApp();
    const b = await browser(app);
    const post = (body: object) =>
      app.inject({
        method: 'POST',
        url: '/api/setup/owner',
        remoteAddress: '203.0.113.9',
        headers: { cookie: b.cookie, 'content-type': 'application/json', 'x-csrf-token': b.csrf },
        payload: JSON.stringify(body),
      });
    const remoteSession = await app.inject({ method: 'GET', url: '/api/session', remoteAddress: '203.0.113.9' });
    expect((remoteSession.json() as SessionInfo).setup.needsSetupCode).toBe(true);
    expect((await post(OWNER)).statusCode).toBe(403);
    expect((await post({ ...OWNER, setupCode: 'AAAA-BBBB' })).statusCode).toBe(403);
    const code = ensureSetupCode(rt.store, rt.dataDir, rt.inMemory) as string;
    expect((await post({ ...OWNER, setupCode: code.toLowerCase() })).statusCode).toBe(200);
  });

  it('saves each step, skips the optional ones and finishes', async () => {
    const { app, rt } = freshApp();
    const b = await browser(app);
    await b.post('/api/setup/owner', OWNER);

    const saved = await b.post('/api/setup/company', company);
    expect(saved.statusCode).toBe(200);
    const state = saved.json() as SetupState;
    expect(state.company).toMatchObject({ companyName: 'Rangmanch Costumes', website: 'https://www.example.com/', brandColour: '#B4236C' });
    expect(state.company.segments.map((s) => s.id)).toEqual(['fashion', 'film_and_ott_teams']);
    expect(rt.cfg.platform.name).toBe('Rangmanch Costumes');
    expect(state.summary.nextStep).toBe('email');

    const email = await b.post('/api/setup/email', { mode: 'file', preset: null, fromName: 'Rangmanch', fromEmail: 'hello@example.com', replyTo: null });
    expect(email.statusCode).toBe(200);
    expect(rt.cfg.mail.from).toBe('Rangmanch <hello@example.com>');

    expect((await b.post('/api/setup/claude', { mode: 'offline' })).statusCode).toBe(200);
    const approvers = await b.post('/api/setup/approvers', { includeMe: true, others: [{ name: 'Meera', email: 'meera@example.com' }] });
    expect(approvers.statusCode).toBe(200);
    const invite = (approvers.json() as SetupApproversResult).invites[0];
    expect(invite?.inviteUrl).toMatch(/\/welcome\/[A-Za-z0-9_-]{40,}$/);
    expect(invite?.user).toMatchObject({ role: 'approver', invitePending: true });

    const schedule = await b.post('/api/setup/schedule', {
      timezone: 'Asia/Kolkata', draftDay: 'mon', draftTime: '10:00', sendDays: ['tue', 'wed', 'thu'], sendTime: '11:30', reportDay: 'mon', reportTime: '09:00', approvalHours: 48,
    });
    expect(schedule.statusCode).toBe(200);
    expect(rt.cfg.schedule.sendSlotsCron).toBe('30 11 * * 2,3,4');

    expect((await b.post('/api/setup/skip', { step: 'company' })).statusCode).toBe(400);
    await b.post('/api/setup/skip', { step: 'contacts' });
    const skipped = (await b.post('/api/setup/skip', { step: 'features' })).json() as SetupState;
    expect(skipped.steps.find((s) => s.id === 'contacts')?.status).toBe('skipped');
    expect(skipped.summary.nextStep).toBe('done');

    const finished = (await b.post('/api/setup/finish')).json() as SetupState;
    expect(finished.summary).toMatchObject({ complete: true, nextStep: null });
    expect(rt.setupComplete).toBe(true);
  });

  it('loads demo data from the first screen', async () => {
    const { app, rt } = freshApp();
    const b = await browser(app);
    await b.post('/api/setup/owner', OWNER);
    const res = await b.post('/api/setup/demo');
    expect(res.statusCode).toBe(200);
    const info = res.json() as SessionInfo;
    expect(info.demo).toBe(true);
    expect(info.setup.complete).toBe(true);
    expect(info.brand.companyName).toBe('Rangmanch Costumes');
    expect(info.offline.mail).toBe(true);
    expect(rt.cfg.mail.transport).toBe('file');
  });
});
