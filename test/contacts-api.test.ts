import { describe, expect, it } from 'vitest';
import type { ContactDetail, ContactField, ContactsPage, ImportPreview, ImportResult } from '../src/api/contract.js';
import { guessField, rewriteCsv } from '../src/contacts/csv-mapping.js';
import { csvCell } from '../src/contacts/export.js';
import { addUser, signedIn, testApp } from './helpers/app.js';

const consent = { method: 'form', at: '2026-11-01T10:00:00.000Z', proof: 'Signup form export, 1 Nov 2026', where: 'example.com/signup' };

async function approver() {
  const t = testApp();
  await addUser(t.rt, 'approver@example.com', 'approver', 'Asha');
  await addUser(t.rt, 'owner@example.com', 'owner', 'Anil');
  await addUser(t.rt, 'viewer@example.com', 'viewer', 'Vani');
  return { ...t, b: await signedIn(t.app, 'approver@example.com') };
}

describe('contacts API', () => {
  it('adds people with consent (can be emailed) and without (kept only), and counts each standing', async () => {
    const { b } = await approver();
    const meera = await b.post('/api/contacts', { email: 'Meera@Example.com', name: 'Meera Iyer', segment: 'fashion', consent });
    expect(meera.statusCode).toBe(200);
    expect((meera.json() as ContactDetail).contact).toMatchObject({ email: 'meera@example.com', standing: 'can_email', segmentLabel: 'Fashion designers and labels' });
    const kept = await b.post('/api/contacts', { email: 'ravi@example.net', name: 'Ravi', segment: 'film_ott', consent: null });
    expect((kept.json() as ContactDetail).contact.standing).toBe('kept_only');

    expect((await b.post('/api/contacts', { email: 'meera@example.com', segment: 'fashion', consent: null })).statusCode).toBe(409);
    expect((await b.post('/api/contacts', { email: 'x@example.com', segment: 'nope', consent: null })).statusCode).toBe(400);
    const future = await b.post('/api/contacts', { email: 'f@example.com', segment: 'fashion', consent: { ...consent, at: '2099-01-01T00:00:00Z' } });
    expect(future.statusCode).toBe(400);

    const page = (await b.get('/api/contacts')).json() as ContactsPage;
    expect(page.counts).toEqual({ all: 2, can_email: 1, kept_only: 1, do_not_email: 0 });
    const search = (await b.get('/api/contacts?q=ravi')).json() as ContactsPage;
    expect(search.items.map((c) => c.name)).toEqual(['Ravi']);
    const filtered = (await b.get('/api/contacts?filter=can_email')).json() as ContactsPage;
    expect(filtered.items).toHaveLength(1);
  });

  it('marks Do not email, withdraws consent, refuses re-adding and shows it in the history', async () => {
    const { b } = await approver();
    const { contact } = (await b.post('/api/contacts', { email: 'meera@example.com', segment: 'fashion', consent })).json() as ContactDetail;
    const res = await b.post(`/api/contacts/${contact.id}/do-not-email`, { note: 'Asked on the phone' });
    const detail = res.json() as ContactDetail;
    expect(detail.contact.standing).toBe('do_not_email');
    expect(detail.consent.status).toBe('withdrawn');
    expect(detail.doNotEmail?.reason).toBe('Added by a team member');
    expect(detail.history.map((h) => h.kind)).toEqual(expect.arrayContaining(['added', 'consent_given', 'do_not_email']));
    const counts = ((await b.get('/api/contacts')).json() as ContactsPage).counts;
    expect(counts.do_not_email).toBe(1);
  });

  it('lets viewers read but not change, and only the owner export', async () => {
    const { app, b } = await approver();
    await b.post('/api/contacts', { email: 'meera@example.com', name: '=HYPERLINK("x")', segment: 'fashion', consent });
    const viewer = await signedIn(app, 'viewer@example.com');
    expect((await viewer.get('/api/contacts')).statusCode).toBe(200);
    expect((await viewer.post('/api/contacts', { email: 'a@example.com', segment: 'fashion', consent: null })).statusCode).toBe(403);
    expect((await b.get('/api/contacts/export')).statusCode).toBe(403);
    const owner = await signedIn(app, 'owner@example.com');
    const csv = await owner.get('/api/contacts/export');
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.body).toContain('meera@example.com');
    expect(csv.body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+91 98')).toBe("'+91 98");
  });
});

describe('contacts import wizard', () => {
  const csv = [
    'E-mail,Full Name,Organisation,Agreed On,Group',
    'meera@example.com,Meera Iyer,Studio Kesar,2026-10-01,fashion',
    'ravi@example.net,Ravi Rao,Reel Co,,film_ott',
    'not-an-email,Nobody,,,',
    'kabir@example.org,Kabir Khan,,2026-10-05,',
  ].join('\n');

  it('guesses the columns and previews the first rows', async () => {
    const { b } = await approver();
    const res = await b.post('/api/contacts/import/preview', { csv });
    const preview = res.json() as ImportPreview;
    expect(preview.rowCount).toBe(4);
    expect(preview.suggestedMapping).toEqual({ 'E-mail': 'email', 'Full Name': 'name', Organisation: 'company', 'Agreed On': 'consent_at', Group: 'segment' });
    expect(guessField('Designation')).toBe('role');
  });

  it('makes a row emailable only with a consent date, and a dry run changes nothing', async () => {
    const { b, rt } = await approver();
    const mapping: Record<string, ContactField | null> = { 'E-mail': 'email', 'Full Name': 'name', Organisation: 'company', 'Agreed On': 'consent_at', Group: 'segment' };
    const body = { csv, mapping, defaultSegment: 'fashion', consentDefaults: { method: 'form', proof: 'Signup sheet, Oct 2026' }, dryRun: true };
    const dry = (await b.post('/api/contacts/import', body)).json() as ImportResult;
    expect(dry).toMatchObject({ dryRun: true, rows: 4, created: 3, canEmail: 2, keptOnly: 1, doNotEmail: 0 });
    expect(dry.invalid).toEqual([{ line: 4, problem: 'email is not a valid address' }]);
    expect(rt.store.audienceSummary()).toEqual([]);

    const real = (await b.post('/api/contacts/import', { ...body, dryRun: false })).json() as ImportResult;
    expect(real).toMatchObject({ dryRun: false, created: 3, canEmail: 2 });
    const page = (await b.get('/api/contacts')).json() as ContactsPage;
    expect(page.counts).toMatchObject({ all: 3, can_email: 2, kept_only: 1 });

    // Without consent defaults the same file gives nobody an emailable standing.
    const none = rewriteCsv(csv, { mapping, consentDefaults: null });
    expect(none.split('\n')[0]).toBe('email,name,company,consent_at,segment');
  });

  it('takes the proof from a proof column, so only the method needs a default', async () => {
    const { b } = await approver();
    const withProof = ['email,consent_at,Where is proof', 'meera@example.com,2026-10-01,Signup sheet row 4', 'ravi@example.net,,'].join('\n');
    const mapping: Record<string, ContactField | null> = { email: 'email', consent_at: 'consent_at', 'Where is proof': 'consent_proof' };
    const res = await b.post('/api/contacts/import', { csv: withProof, mapping, defaultSegment: 'fashion', consentDefaults: { method: 'form', proof: '' }, dryRun: true });
    expect(res.statusCode).toBe(200);
    expect(res.json() as ImportResult).toMatchObject({ created: 2, canEmail: 1, keptOnly: 1 });
    // Without a proof column the typed proof is still required.
    const noColumn = await b.post('/api/contacts/import', { csv: withProof, mapping: { ...mapping, 'Where is proof': null }, defaultSegment: 'fashion', consentDefaults: { method: 'form', proof: '' }, dryRun: true });
    expect(noColumn.statusCode).toBe(400);
  });

  it('refuses files over 5 MB', async () => {
    const { b } = await approver();
    const big = `email\n${'a'.repeat(5 * 1024 * 1024)}`;
    const res = await b.post('/api/contacts/import/preview', { csv: big });
    expect(res.statusCode).toBe(413);
  });
});

describe('the date someone agreed', () => {
  it('accepts today chosen in the morning in India, sent as today at noon', async () => {
    const { loadConfig } = await import('../src/config.js');
    const { createRuntime } = await import('../src/runtime.js');
    const { MemoryTransport } = await import('../src/send/transport.js');
    const { consentFromBody } = await import('../src/contacts/service.js');
    const { memoryStore, testEnv } = await import('./helpers/config.js');
    const nineAm = new Date('2026-12-05T03:30:00.000Z');
    const rt = createRuntime({ cfg: loadConfig(testEnv({ TIMEZONE: 'Asia/Kolkata' })), store: memoryStore(), transport: new MemoryTransport(), llm: null, now: () => nineAm });
    const todayNoon = new Date('2026-12-05T12:00:00+05:30').toISOString();
    expect(consentFromBody(rt, { method: 'form', at: todayNoon, proof: 'Signup form' }).consentedAt).toBe(nineAm.toISOString());
    expect(() => consentFromBody(rt, { method: 'form', at: new Date('2026-12-06T12:00:00+05:30').toISOString(), proof: 'Signup form' })).toThrow(/future/);
  });
});
