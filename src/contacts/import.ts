/**
 * Contact import from a CSV file, with the consent rules of plan section 5.3:
 * a row is Track A (consent "granted") only with a valid consent date, a valid consent method
 * and a proof; every other valid row is Track B (consent "none": kept, never emailed by the agent).
 * A row whose address is on the "do not email" list is not imported at all, so a re-import cannot
 * bring back the details of someone who unsubscribed or asked to be erased.
 * Reports and logs carry line numbers and counts, never email addresses.
 */
import { isEmail, type Config } from '../config.js';
import type { Store } from '../db/store.js';
import type { ConsentInput, ConsentMethod, ContactInput } from '../types.js';
import { normalizeEmail } from '../util/crypto.js';
import { log } from '../util/log.js';

// ---------------------------------------------------------------------------
// CSV (RFC 4180)
// ---------------------------------------------------------------------------

interface CsvRecord {
  /** Line of the file where the record starts (1 = first line). */
  line: number;
  fields: string[];
}

/** Parses CSV text into records, remembering where each one starts. Empty lines are skipped. */
function readRecords(input: string): CsvRecord[] {
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  const endRecord = (): void => {
    fields.push(field);
    if (!(fields.length === 1 && fields[0] === '')) records.push({ line: recordLine, fields });
    fields = [];
    field = '';
  };

  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    const next = src.charAt(i + 1);
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 2;
      } else if (ch === '"') {
        inQuotes = false;
        i += 1;
      } else {
        if (ch === '\n' || (ch === '\r' && next !== '\n')) line++;
        field += ch;
        i += 1;
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      endRecord();
      i += ch === '\r' && next === '\n' ? 2 : 1;
      line++;
      recordLine = line;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (inQuotes || field !== '' || fields.length > 0) endRecord();
  return records;
}

/** RFC 4180 CSV: byte order mark, CRLF or LF, quoted fields with commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  return readRecords(text).map((record) => record.fields);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface ImportReport {
  rows: number;
  created: number;
  updated: number;
  /** Saved, with a granted consent on record afterwards (they are not on the "do not email" list). */
  trackA: number;
  /** Saved, without a granted consent on record: kept, never emailed. */
  trackB: number;
  /** Track B rows whose withdrawn consent stayed withdrawn. */
  keptWithdrawn: number;
  /** On the "do not email" list, so not imported. */
  suppressed: number;
  invalid: Array<{ line: number; problem: string }>;
}

const COLUMNS = [
  'email', 'name', 'company', 'role', 'segment', 'country', 'source', 'last_activity_at', 'consent_method',
  'consent_at', 'consent_where', 'consent_proof', 'notice_version', 'consent_wording', 'topics', 'consent_ip',
  'consent_user_agent',
] as const;
type Column = (typeof COLUMNS)[number];

const METHODS: readonly ConsentMethod[] = ['form', 'written_reply', 'other'];
const MAX_FIELD_CHARS = 2000;

interface ParsedRow {
  contact: ContactInput;
  consent: ConsentInput;
}

function isColumn(name: string): name is Column {
  return (COLUMNS as readonly string[]).includes(name);
}

/** Header names: trimmed, lower-case, spaces as "_"; "group" stands for "segment". */
function mapHeader(header: readonly string[]): Map<Column, number> {
  const columns = new Map<Column, number>();
  const names = header.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  names.forEach((name, index) => {
    if (isColumn(name) && !columns.has(name)) columns.set(name, index);
  });
  const group = names.indexOf('group');
  if (!columns.has('segment') && group !== -1) columns.set('segment', group);
  return columns;
}

/** "Written reply" → "written_reply". */
function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function orNull(value: string): string | null {
  return value === '' ? null : value;
}

// Dates ---------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

/** How far `timezone` is ahead of UTC at instant `at`, in milliseconds. */
function zoneOffsetMs(at: number, timezone: string): number {
  let fmt = formatters.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timezone, fmt);
  }
  const parts = fmt.formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return local - Math.floor(at / 1000) * 1000;
}

/** The instant when the wall clock in `timezone` shows the given local time. */
function zonedTimeToUtc(fields: readonly [number, number, number, number, number, number, number], timezone: string): number {
  const [y, mo, d, h, mi, s, ms] = fields;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  const first = asUtc - zoneOffsetMs(asUtc, timezone);
  return asUtc - zoneOffsetMs(first, timezone); // second pass settles daylight-saving changes
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Reads "YYYY-MM-DD" or an ISO date and time. Without a zone, the time is read in `timezone`
 * (a date alone means midnight there). Returns epoch milliseconds, or null.
 */
function parseWhen(value: string, timezone: string): number | null {
  const m = DATE_RE.exec(value.trim());
  if (!m) return null;
  const num = (index: number): number => Number(m[index] ?? 0);
  const [y, mo, d, h, mi, s] = [num(1), num(2), num(3), num(4), num(5), num(6)];
  const ms = Number((m[7] ?? '0').padEnd(3, '0').slice(0, 3));
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59 || s > 59) return null;
  const zone = m[8];
  if (!zone) return zonedTimeToUtc([y, mo, d, h, mi, s, ms], timezone);
  if (zone.toUpperCase() === 'Z') return Date.UTC(y, mo - 1, d, h, mi, s, ms);
  const digits = zone.replace(':', '');
  const offsetMin = Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5));
  if (offsetMin > 14 * 60 || Number(digits.slice(3, 5)) > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - (zone.startsWith('-') ? -1 : 1) * offsetMin * 60_000;
}

// Rows ----------------------------------------------------------------------

function consentFrom(get: (column: Column) => string, timezone: string, now: number): ConsentInput {
  const method = METHODS.find((m) => m === slug(get('consent_method')));
  const raw = get('consent_at');
  const at = raw ? parseWhen(raw, timezone) : null;
  const proof = get('consent_proof');
  // Track A needs all three; anything less is Track B.
  if (!method || at === null || at > now || !proof) return { status: 'none' };
  const topics = [...new Set(get('topics').split(';').map((t) => t.trim()).filter(Boolean))];
  return {
    status: 'granted',
    method,
    consentedAt: new Date(at).toISOString(),
    proof,
    noticeVersion: orNull(get('notice_version')),
    wording: orNull(get('consent_wording')),
    where: orNull(get('consent_where')),
    ip: orNull(get('consent_ip')),
    userAgent: orNull(get('consent_user_agent')),
    topics,
  };
}

function parseRow(
  record: CsvRecord,
  columns: Map<Column, number>,
  cfg: Config,
  defaultSegment: string | null,
  now: number,
): ParsedRow | { problem: string } {
  const get = (column: Column): string => {
    const index = columns.get(column);
    return index === undefined ? '' : (record.fields[index] ?? '').trim();
  };
  for (const column of columns.keys()) {
    if (get(column).length > MAX_FIELD_CHARS) return { problem: `${column} is longer than ${MAX_FIELD_CHARS} characters` };
  }

  const rawEmail = get('email');
  if (!rawEmail) return { problem: 'email is empty' };
  if (!isEmail(rawEmail)) return { problem: 'email is not a valid address' };

  const segmentIds = cfg.segments.map((s) => s.id);
  const givenSegment = slug(get('segment'));
  const segment = givenSegment || defaultSegment;
  if (!segment) return { problem: `segment is empty (use one of: ${segmentIds.join(', ')})` };
  if (!segmentIds.includes(segment)) return { problem: `segment "${givenSegment}" is not one of: ${segmentIds.join(', ')}` };

  let lastActivityAt: string | null = null;
  const activity = get('last_activity_at');
  if (activity) {
    const at = parseWhen(activity, cfg.schedule.timezone);
    if (at === null) return { problem: 'last_activity_at is not a date (use YYYY-MM-DD or an ISO date and time)' };
    if (at > now) return { problem: 'last_activity_at lies in the future' };
    lastActivityAt = new Date(at).toISOString();
  }

  const country = get('country');
  return {
    contact: {
      email: normalizeEmail(rawEmail),
      name: orNull(get('name')),
      company: orNull(get('company')),
      role: orNull(get('role')),
      segment,
      country: orNull(/^[a-z]{2}$/i.test(country) ? country.toUpperCase() : country),
      source: orNull(get('source')),
      lastActivityAt,
    },
    consent: consentFrom(get, cfg.schedule.timezone, now),
  };
}

/**
 * Writes one row and counts it by the consent on record afterwards. An address on the "do not email"
 * list is skipped: nothing about the person is saved or changed.
 */
function saveRow(store: Store, row: ParsedRow, report: ImportReport): void {
  if (store.isSuppressed(row.contact.email)) {
    report.suppressed++;
    return;
  }
  const { id, created } = store.upsertContact(row.contact);
  if (created) report.created++;
  else report.updated++;
  if (store.setConsent(id, row.consent) === 'kept_withdrawn') report.keptWithdrawn++;
  if (store.getConsent(id)?.status === 'granted') report.trackA++;
  else report.trackB++;
}

class DryRunRollback extends Error {}

function counts(report: ImportReport): Record<string, number> {
  const { invalid, ...rest } = report;
  return { ...rest, invalid: invalid.length };
}

/**
 * Imports contacts from CSV text (columns in docs/ARCHITECTURE.md). A real run writes in one
 * transaction and adds one 'contacts.import' audit entry with counts only. A dry run does the same
 * work inside a transaction that is always rolled back, so its counts are exact and nothing is kept.
 * Throws when the file has no header row or no email column.
 */
export function importContacts(
  store: Store,
  csvText: string,
  cfg: Config,
  opts: { actor: string; defaultSegment?: string; dryRun?: boolean },
): ImportReport {
  const actor = typeof opts.actor === 'string' ? opts.actor.trim() : '';
  if (!actor) throw new Error('actor is required');
  const segmentIds = cfg.segments.map((s) => s.id);
  const defaultSegment = opts.defaultSegment === undefined ? null : slug(opts.defaultSegment) || null;
  if (defaultSegment !== null && !segmentIds.includes(defaultSegment)) {
    throw new Error(`The default segment "${defaultSegment}" is not one of: ${segmentIds.join(', ')}`);
  }

  const [header, ...records] = readRecords(typeof csvText === 'string' ? csvText : '');
  if (!header) throw new Error('The CSV file is empty');
  const columns = mapHeader(header.fields);
  if (!columns.has('email')) throw new Error('The CSV file needs an "email" column in its first row');

  const report: ImportReport = { rows: 0, created: 0, updated: 0, trackA: 0, trackB: 0, keptWithdrawn: 0, suppressed: 0, invalid: [] };
  const rows: ParsedRow[] = [];
  const firstLineOf = new Map<string, number>();
  const now = Date.now();
  for (const record of records) {
    if (record.fields.every((f) => f.trim() === '')) continue;
    report.rows++;
    const parsed = parseRow(record, columns, cfg, defaultSegment, now);
    if ('problem' in parsed) {
      report.invalid.push({ line: record.line, problem: parsed.problem });
      continue;
    }
    const earlier = firstLineOf.get(parsed.contact.email);
    if (earlier !== undefined) {
      report.invalid.push({ line: record.line, problem: `same email address as line ${earlier}` });
      continue;
    }
    firstLineOf.set(parsed.contact.email, record.line);
    rows.push(parsed);
  }

  try {
    store.tx(() => {
      for (const row of rows) saveRow(store, row, report);
      if (opts.dryRun) throw new DryRunRollback();
      store.audit(actor, 'contacts.import', null, counts(report));
    });
  } catch (err) {
    if (!(err instanceof DryRunRollback)) throw err;
  }
  log.info(opts.dryRun ? 'contacts import checked (dry run, nothing saved)' : 'contacts imported', counts(report));
  return report;
}
