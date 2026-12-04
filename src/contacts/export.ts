/**
 * Contacts as a CSV file in the version 1 import format, so an export can be imported again.
 * Cells that a spreadsheet would run as a formula (=, +, -, @) get a leading apostrophe.
 */
import type { ContactsExportQuery } from '../api/contract.js';
import type { Runtime } from '../runtime.js';

type Row = Record<string, unknown>;

const HEADER = [
  'email', 'name', 'company', 'role', 'segment', 'country', 'source', 'last_activity_at', 'consent_method', 'consent_at',
  'consent_where', 'consent_proof', 'notice_version', 'consent_wording', 'topics', 'standing',
];

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function topics(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((t) => typeof t === 'string').join(';') : '';
  } catch {
    return '';
  }
}

export function exportContactsCsv(rt: Runtime, q: ContactsExportQuery): { csv: string; rows: number } {
  const standing = `CASE WHEN s.email_hash IS NOT NULL THEN 'do_not_email' WHEN cs.status = 'granted' THEN 'can_email' ELSE 'kept_only' END`;
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.segment) {
    where.push('c.segment = ?');
    args.push(q.segment);
  }
  if (q.filter && q.filter !== 'all') {
    where.push(`${standing} = ?`);
    args.push(q.filter);
  }
  const rows = rt.store.db
    .prepare(
      `SELECT c.*, cs.status AS consent_status, cs.method, cs.consented_at, cs.where_text, cs.proof, cs.notice_version, cs.wording, cs.topics,
         ${standing} AS standing
       FROM contacts c LEFT JOIN consents cs ON cs.contact_id = c.id LEFT JOIN suppressions s ON s.email_hash = c.email_hash
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.id`,
    )
    .all(...args) as Row[];
  const lines = [HEADER.join(',')];
  for (const r of rows) {
    const granted = r.consent_status === 'granted';
    lines.push(
      [
        r.email, r.name, r.company, r.role, r.segment, r.country, r.source, r.last_activity_at,
        granted ? r.method : '', granted ? r.consented_at : '', granted ? r.where_text : '', granted ? r.proof : '',
        granted ? r.notice_version : '', granted ? r.wording : '', granted ? topics(r.topics) : '', r.standing,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return { csv: `${lines.join('\r\n')}\r\n`, rows: rows.length };
}
