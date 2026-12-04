import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importContacts, parseCsv } from '../src/contacts/import.js';
import { memoryStore, testConfig } from './helpers/config.js';

const cfg = testConfig(); // TIMEZONE defaults to Asia/Kolkata
const exampleCsv = readFileSync('examples/contacts.example.csv', 'utf8');
const actor = 'cli:test';

beforeEach(() => {
  vi.stubEnv('OUTREACH_SILENT', '1'); // keeps test output quiet; the logging test turns it back on
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('parseCsv', () => {
  it('reads plain rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a,b')).toEqual([['a', 'b']]);
    expect(parseCsv('')).toEqual([]);
  });

  it('handles a byte order mark, CRLF, lone CR and blank lines', () => {
    expect(parseCsv('\uFEFFemail,name\r\nx@example.com,Priya\r\n')).toEqual([['email', 'name'], ['x@example.com', 'Priya']]);
    expect(parseCsv('a,b\rc,d')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('a\n\n\r\nb\n\n')).toEqual([['a'], ['b']]);
  });

  it('handles quoted commas, quotes and line breaks, and empty fields', () => {
    expect(parseCsv('a,b\n"Shah, Priya","say ""hi"""\n')).toEqual([['a', 'b'], ['Shah, Priya', 'say "hi"']]);
    expect(parseCsv('"line one\r\nline two",x\n')).toEqual([['line one\r\nline two', 'x']]);
    expect(parseCsv('a,,c\n,,\n"",x\n')).toEqual([['a', '', 'c'], ['', '', ''], ['', 'x']]);
  });

  it('is lenient with broken quoting', () => {
    expect(parseCsv('"abc')).toEqual([['abc']]);
    expect(parseCsv('ab"c,"d"e')).toEqual([['ab"c', 'de']]);
  });
});

describe('importContacts', () => {
  it('imports the example file: Track A with full consent, Track B otherwise, one bad address', () => {
    const store = memoryStore();
    const report = importContacts(store, exampleCsv, cfg, { actor });
    expect(report).toEqual({
      rows: 9,
      created: 8,
      updated: 0,
      trackA: 4,
      trackB: 4,
      keptWithdrawn: 0,
      suppressed: 0,
      invalid: [{ line: 9, problem: 'email is not a valid address' }],
    });

    const priya = store.getContactByEmail('priya.shah@example.com');
    expect(priya).toMatchObject({ name: 'Priya Shah', company: 'Shah Studio', role: 'Designer', segment: 'fashion', country: 'IN', source: 'Sign-up form' });
    expect(priya?.lastActivityAt).toBe('2026-11-19T18:30:00.000Z'); // a date alone is midnight in TIMEZONE
    expect(store.getConsent(priya?.id ?? 0)).toMatchObject({
      status: 'granted',
      method: 'form',
      consentedAt: '2026-10-12T04:00:00.000Z',
      where: 'https://www.example.com/signup',
      proof: 'form-submission-1042',
      noticeVersion: 'v1',
      wording: 'Email me about new Example Platform features, about once every two weeks. I can unsubscribe at any time with one click.',
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)',
      topics: ['fashion'],
    });

    const arjun = store.getContactByEmail('arjun.mehta@example.com');
    expect(arjun).toMatchObject({ company: 'Mehta Costumes, Mumbai', country: 'IN', segment: 'film_ott' });
    expect(store.getConsent(arjun?.id ?? 0)).toMatchObject({
      status: 'granted',
      method: 'written_reply',
      consentedAt: '2026-09-27T18:30:00.000Z',
      ip: null,
      topics: ['film_ott', 'fashion'],
    });

    const sana = store.getContactByEmail('SANA.IQBAL@example.com');
    expect(sana).toMatchObject({ email: 'sana.iqbal@example.com', segment: 'fashion', country: 'AE', lastActivityAt: '2026-11-28T18:45:00.000Z' });

    for (const email of ['neha.kapoor@example.com', 'rahul.verma@example.com', 'kabir.rao@example.com', 'studio@example.com']) {
      const contact = store.getContactByEmail(email);
      expect(contact, email).not.toBeNull();
      expect(store.getConsent(contact?.id ?? 0)?.status, email).toBe('none');
    }
    expect(store.getContactByEmail('studio@example.com')?.name).toBeNull();

    expect(store.audienceSummary()).toEqual([
      { segment: 'fashion', total: 4, granted: 2, withdrawn: 0, none: 2, suppressed: 0, sendable: 2 },
      { segment: 'film_ott', total: 4, granted: 2, withdrawn: 0, none: 2, suppressed: 0, sendable: 2 },
    ]);
  });

  it('writes one audit entry with counts only', () => {
    const store = memoryStore();
    importContacts(store, exampleCsv, cfg, { actor });
    const entries = store.auditLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actor, action: 'contacts.import', campaignId: null });
    expect(entries[0]?.detail).toEqual({ rows: 9, created: 8, updated: 0, trackA: 4, trackB: 4, keptWithdrawn: 0, suppressed: 0, invalid: 1 });
  });

  it('never logs or reports email addresses', () => {
    vi.stubEnv('OUTREACH_SILENT', '');
    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    const report = importContacts(memoryStore(), exampleCsv, cfg, { actor });
    expect(writes.join('')).toContain('contacts imported');
    expect(writes.join('')).not.toMatch(/example\.com|meera/i);
    expect(JSON.stringify(report.invalid)).not.toMatch(/meera/i);
  });

  it('dry run gives the same report and writes nothing', () => {
    const store = memoryStore();
    const dry = importContacts(store, exampleCsv, cfg, { actor, dryRun: true });
    expect(dry).toEqual(importContacts(memoryStore(), exampleCsv, cfg, { actor }));
    expect(store.getContactByEmail('priya.shah@example.com')).toBeNull();
    expect(store.audienceSummary()).toEqual([]);
    expect(store.auditLog()).toEqual([]);
  });

  it('updates on a re-import and never turns an existing consent into "none"', () => {
    const store = memoryStore();
    importContacts(store, exampleCsv, cfg, { actor });
    const again = importContacts(store, exampleCsv, cfg, { actor });
    expect(again).toMatchObject({ rows: 9, created: 0, updated: 8, trackA: 4, trackB: 4 });

    // The row has no consent, but the consent on record stays, so the person is still Track A.
    const noConsent = 'email,name,segment\npriya.shah@example.com,Priya S.,fashion\n';
    expect(importContacts(store, noConsent, cfg, { actor })).toMatchObject({ updated: 1, trackA: 1, trackB: 0 });
    const priya = store.getContactByEmail('priya.shah@example.com');
    expect(priya?.name).toBe('Priya S.');
    expect(store.getConsent(priya?.id ?? 0)?.status).toBe('granted');
  });

  it('never re-grants a withdrawn consent from an old record, and counts the row in Track B', () => {
    const store = memoryStore();
    importContacts(store, exampleCsv, cfg, { actor });
    const priya = store.getContactByEmail('priya.shah@example.com');
    store.withdrawConsent(priya?.id ?? 0, 'reply');
    const report = importContacts(store, exampleCsv, cfg, { actor });
    expect(report).toMatchObject({ updated: 8, trackA: 3, trackB: 5, keptWithdrawn: 1, suppressed: 0 });
    expect(store.getConsent(priya?.id ?? 0)?.status).toBe('withdrawn');
  });

  it('skips people on the "do not email" list: nothing about them is saved or changed', () => {
    const store = memoryStore();
    store.suppress({ email: 'ishaan.bose@example.com' }, 'manual', 'asked by phone', 'admin'); // a Track A row
    store.suppress({ email: 'neha.kapoor@example.com' }, 'hard_bounce'); // a Track B row
    const report = importContacts(store, exampleCsv, cfg, { actor });
    expect(report).toMatchObject({ rows: 9, created: 6, updated: 0, trackA: 3, trackB: 3, keptWithdrawn: 0, suppressed: 2 });
    expect(store.getContactByEmail('ishaan.bose@example.com')).toBeNull();
    expect(store.getContactByEmail('neha.kapoor@example.com')).toBeNull();
    expect(store.eligibleRecipients('film_ott', { minDaysBetweenEmails: 7 }).map((r) => r.email)).toEqual(['arjun.mehta@example.com']);

    // An unsubscribed person keeps the details and the consent they had when they left.
    const priya = store.getContactByEmail('priya.shah@example.com');
    store.suppress({ email: 'priya.shah@example.com' }, 'unsubscribed', null, 'link');
    const renamed = exampleCsv.replace('Priya Shah', 'Someone Else');
    expect(importContacts(store, renamed, cfg, { actor })).toMatchObject({ updated: 5, trackA: 2, trackB: 3, suppressed: 3 });
    expect(store.getContactByEmail('priya.shah@example.com')?.name).toBe('Priya Shah');
    expect(store.getConsent(priya?.id ?? 0)?.status).toBe('withdrawn');

    // Consent dated after an old withdrawal counts only once the address is off the list.
    const { id } = store.upsertContact({ email: 'old@example.com', segment: 'fashion' });
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2025-01-01T00:00:00Z', proof: 'x' });
    store.withdrawConsent(id, 'manual', '2025-06-01T00:00:00Z');
    const fresh = 'email,segment,consent_method,consent_at,consent_proof\nold@example.com,fashion,form,2026-10-01,form-9\n';
    store.suppress({ email: 'old@example.com' }, 'manual');
    expect(importContacts(store, fresh, cfg, { actor })).toMatchObject({ updated: 0, trackA: 0, trackB: 0, suppressed: 1 });
    expect(store.getConsent(id)?.status).toBe('withdrawn');
    store.unsuppress('old@example.com');
    expect(importContacts(store, fresh, cfg, { actor })).toMatchObject({ updated: 1, trackA: 1, keptWithdrawn: 0, suppressed: 0 });
    expect(store.getConsent(id)?.status).toBe('granted'); // the store accepts consent dated after the withdrawal
  });

  it('never brings back an erased person, in a dry run or a real one', () => {
    const store = memoryStore();
    importContacts(store, exampleCsv, cfg, { actor });
    expect(store.eraseContact('priya.shah@example.com', 'cli:test')).toBe(true);
    const dry = importContacts(store, exampleCsv, cfg, { actor, dryRun: true });
    const real = importContacts(store, exampleCsv, cfg, { actor });
    for (const report of [dry, real]) {
      expect(report).toMatchObject({ rows: 9, created: 0, updated: 7, trackA: 3, trackB: 4, suppressed: 1 });
    }
    expect(store.getContactByEmail('priya.shah@example.com')).toBeNull();
    expect(store.audienceSummary().find((r) => r.segment === 'fashion')).toMatchObject({ total: 3, granted: 1, sendable: 1 });
  });

  it('normalises headers, accepts "group" for "segment" and plain-words consent methods', () => {
    const store = memoryStore();
    const csv = ' EMAIL ,Full Name,Group,Consent At,Consent Method,Consent Proof,Country\nKiran@Example.com,Kiran,Film_OTT,2026-11-01T10:00,Written reply,reply#7,India\n';
    const report = importContacts(store, csv, cfg, { actor });
    expect(report).toMatchObject({ rows: 1, created: 1, trackA: 1, invalid: [] });
    const kiran = store.getContactByEmail('kiran@example.com');
    expect(kiran).toMatchObject({ segment: 'film_ott', country: 'India', name: null }); // "Full Name" is not a known column
    expect(store.getConsent(kiran?.id ?? 0)).toMatchObject({ method: 'written_reply', consentedAt: '2026-11-01T04:30:00.000Z', proof: 'reply#7' });
  });

  it('uses the default segment only when the row has none, and rejects unknown segments', () => {
    const store = memoryStore();
    const csv = 'email,segment\none@example.com,\ntwo@example.com,fashion\nthree@example.com,tv\n';
    const report = importContacts(store, csv, cfg, { actor, defaultSegment: 'film_ott' });
    expect(report.invalid).toEqual([{ line: 4, problem: 'segment "tv" is not one of: fashion, film_ott' }]);
    expect(store.getContactByEmail('one@example.com')?.segment).toBe('film_ott');
    expect(store.getContactByEmail('two@example.com')?.segment).toBe('fashion');
    const noDefault = importContacts(memoryStore(), 'email\nfour@example.com\n', cfg, { actor });
    expect(noDefault.invalid).toEqual([{ line: 2, problem: 'segment is empty (use one of: fashion, film_ott)' }]);
    expect(() => importContacts(memoryStore(), csv, cfg, { actor, defaultSegment: 'tv' })).toThrow(/default segment "tv"/);
  });

  it('grants consent only with a valid past date, a known method and a proof', () => {
    const store = memoryStore();
    const rows = [
      'email,segment,consent_method,consent_at,consent_proof',
      'a@example.com,fashion,form,2099-01-01,proof', // in the future
      'b@example.com,fashion,form,2026-02-30,proof', // not a real day
      'c@example.com,fashion,form,04/12/2026,proof', // not YYYY-MM-DD
      'd@example.com,fashion,phone call,2026-11-01,proof', // unknown method
      'e@example.com,fashion,form,2026-11-01,', // no proof
      'f@example.com,fashion,other,2026-11-01T10:00:00-05:00,proof', // with a zone
      'g@example.com,fashion,FORM,2026-11-01T23:59:59.999Z,proof',
    ].join('\n');
    const report = importContacts(store, rows, cfg, { actor });
    expect(report).toMatchObject({ rows: 7, trackA: 2, trackB: 5, invalid: [] });
    const status = (email: string): string | undefined => store.getConsent(store.getContactByEmail(email)?.id ?? 0)?.status;
    expect(['a', 'b', 'c', 'd', 'e'].map((x) => status(`${x}@example.com`))).toEqual(['none', 'none', 'none', 'none', 'none']);
    expect(store.getConsent(store.getContactByEmail('f@example.com')?.id ?? 0)?.consentedAt).toBe('2026-11-01T15:00:00.000Z');
    expect(store.getConsent(store.getContactByEmail('g@example.com')?.id ?? 0)?.consentedAt).toBe('2026-11-01T23:59:59.999Z');
  });

  it('reports bad rows by line, including duplicates, bad activity dates and oversized fields', () => {
    const csv = [
      'email,segment,last_activity_at,name',
      'one@example.com,fashion,,One',
      '"two',
      'lines"@example.com,fashion,,Two', // a quoted line break inside the address
      'ONE@example.com,fashion,,Again',
      'three@example.com,fashion,last week,Three',
      'four@example.com,fashion,2099-01-01,Four',
      `five@example.com,fashion,,${'x'.repeat(2001)}`,
      ',,,',
      'six@example.com,fashion,2026-11-30,Six',
    ].join('\r\n');
    const report = importContacts(memoryStore(), csv, cfg, { actor });
    expect(report.rows).toBe(7);
    expect(report.invalid).toEqual([
      { line: 3, problem: 'email is not a valid address' },
      { line: 5, problem: 'same email address as line 2' },
      { line: 6, problem: 'last_activity_at is not a date (use YYYY-MM-DD or an ISO date and time)' },
      { line: 7, problem: 'last_activity_at lies in the future' },
      { line: 8, problem: 'name is longer than 2000 characters' },
    ]);
    expect(report.created).toBe(2);
  });

  it('refuses a file without a header row or an email column, and requires an actor', () => {
    expect(() => importContacts(memoryStore(), '', cfg, { actor })).toThrow(/empty/);
    expect(() => importContacts(memoryStore(), 'name,segment\nPriya,fashion\n', cfg, { actor })).toThrow(/"email" column/);
    expect(() => importContacts(memoryStore(), exampleCsv, cfg, { actor: ' ' })).toThrow(/actor/);
  });
});
