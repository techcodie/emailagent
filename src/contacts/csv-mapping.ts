/**
 * The import wizard's middle steps: guess which column is which, then rewrite any spreadsheet into
 * the version 1 import format, so the one tested importer (with its consent rules and dry run)
 * does the real work. Consent defaults only fill a method and proof for rows that already have a
 * consent date: a row without a date always stays "kept only".
 */
import type { ContactField, ImportPreview, ImportRequest, ImportResult } from '../api/contract.js';
import type { Runtime } from '../runtime.js';
import { ApiHttpError } from '../web/api/context.js';
import { importContacts, parseCsv } from './import.js';

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export const CONTACT_FIELDS: readonly ContactField[] = [
  'email', 'name', 'company', 'role', 'segment', 'country', 'source', 'last_activity_at', 'consent_method', 'consent_at',
  'consent_where', 'consent_proof', 'notice_version', 'consent_wording', 'topics', 'consent_ip', 'consent_user_agent',
];

/** Words people put in their own headers, per field. Checked after an exact match. */
const GUESSES: ReadonlyArray<[ContactField, RegExp]> = [
  ['email', /^(e-?mail|email address|e-?mail id|mail|email_id)$/],
  ['name', /^(full name|name|contact name|contact|person|first name)$/],
  ['company', /^(company|organisation|organization|brand|label|business|firm|studio|production house)$/],
  ['role', /^(role|title|job title|designation|position)$/],
  ['segment', /^(segment|group|list|category|audience)$/],
  ['country', /^(country|nation)$/],
  ['source', /^(source|lead source|where from)$/],
  ['last_activity_at', /^(last activity|last active|last seen|last order)$/],
  ['consent_at', /^(consent( date| at| on)?|opt-?in( date)?|agreed( on| date)?|date agreed|subscribed( on| date)?|signed up( on)?)$/],
  ['consent_method', /^(consent method|how (they )?agreed|opt-?in method)$/],
  ['consent_proof', /^(consent proof|proof|evidence)$/],
  ['consent_where', /^(consent where|where (they )?agreed|signup page|form)$/],
];

function headerKey(h: string): string {
  return h.trim().toLowerCase().replace(/[_\s]+/g, ' ');
}

export function guessField(header: string): ContactField | null {
  const key = headerKey(header);
  const exact = CONTACT_FIELDS.find((f) => f.replace(/_/g, ' ') === key);
  if (exact) return exact;
  return GUESSES.find(([, re]) => re.test(key))?.[0] ?? null;
}

function checkSize(csv: string): void {
  if (Buffer.byteLength(csv, 'utf8') > MAX_IMPORT_BYTES) {
    throw new ApiHttpError(413, 'too_large', 'That file is larger than 5 MB. Please split it into smaller files.');
  }
}

export function previewImport(csv: string): ImportPreview {
  checkSize(csv);
  const [header, ...rows] = parseCsv(csv);
  if (!header || header.every((h) => h.trim() === '')) throw new ApiHttpError(400, 'bad_request', 'The file looks empty. Please check it has a first row with column names.');
  const used = new Set<ContactField>();
  const suggestedMapping: Record<string, ContactField | null> = {};
  for (const column of header) {
    const guess = guessField(column);
    suggestedMapping[column] = guess && !used.has(guess) ? guess : null;
    if (guess) used.add(guess);
  }
  const filled = rows.filter((r) => r.some((f) => f.trim() !== ''));
  return { columns: header, sampleRows: filled.slice(0, 5), rowCount: filled.length, suggestedMapping };
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The file rewritten with our column names; unmapped columns are left out. */
export function rewriteCsv(csv: string, req: Pick<ImportRequest, 'mapping' | 'consentDefaults'>): string {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return '';
  const picks: Array<{ index: number; field: ContactField }> = [];
  const seen = new Set<ContactField>();
  header.forEach((column, index) => {
    const field = req.mapping[column];
    if (field && CONTACT_FIELDS.includes(field) && !seen.has(field)) {
      seen.add(field);
      picks.push({ index, field });
    }
  });
  const defaults = req.consentDefaults;
  const extra: ContactField[] = [];
  if (defaults && seen.has('consent_at')) {
    if (!seen.has('consent_method')) extra.push('consent_method');
    if (!seen.has('consent_proof')) extra.push('consent_proof');
    if (defaults.where && !seen.has('consent_where')) extra.push('consent_where');
  }
  const lines = [[...picks.map((p) => p.field), ...extra].join(',')];
  const atIndex = picks.find((p) => p.field === 'consent_at')?.index;
  for (const row of rows) {
    const cells = picks.map((p) => row[p.index] ?? '');
    const hasDate = atIndex !== undefined && (row[atIndex] ?? '').trim() !== '';
    for (const field of extra) {
      if (!hasDate || !defaults) cells.push('');
      else if (field === 'consent_method') cells.push(defaults.method);
      else if (field === 'consent_proof') cells.push(defaults.proof);
      else cells.push(defaults.where ?? '');
    }
    lines.push(cells.map(csvCell).join(','));
  }
  return lines.join('\n');
}

export function runImport(rt: Runtime, req: ImportRequest, actor: string): ImportResult {
  checkSize(req.csv);
  if (!Object.values(req.mapping).includes('email')) {
    throw new ApiHttpError(400, 'bad_request', 'Please choose which column has the email address.', { mapping: 'Choose the email column.' });
  }
  if (!rt.cfg.segments.some((s) => s.id === req.defaultSegment)) {
    throw new ApiHttpError(400, 'bad_request', 'Please pick a group for rows that have none.', { defaultSegment: 'Pick a group.' });
  }
  // A proof column in the file stands in for the typed proof; otherwise rows with a date need one.
  if (req.consentDefaults && !req.consentDefaults.proof.trim() && !Object.values(req.mapping).includes('consent_proof')) {
    throw new ApiHttpError(400, 'bad_request', 'Please say where the proof of their agreement is kept.', { 'consentDefaults.proof': 'Please fill this in.' });
  }
  let report;
  try {
    report = importContacts(rt.store, rewriteCsv(req.csv, req), rt.cfg, { actor, defaultSegment: req.defaultSegment, dryRun: req.dryRun });
  } catch (err) {
    throw new ApiHttpError(400, 'bad_request', err instanceof Error ? err.message : 'The file could not be read.');
  }
  return {
    dryRun: req.dryRun,
    rows: report.rows,
    created: report.created,
    updated: report.updated,
    canEmail: report.trackA,
    keptOnly: report.trackB,
    keptWithdrawn: report.keptWithdrawn,
    doNotEmail: report.suppressed,
    invalid: report.invalid,
  };
}
