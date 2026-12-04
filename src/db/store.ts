import Database from 'better-sqlite3';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  AudienceRow,
  AuditEntry,
  Campaign,
  CampaignStats,
  CampaignStatus,
  ClaimLink,
  ConsentInput,
  ConsentMethod,
  ConsentRecord,
  ConsentStatus,
  Contact,
  ContactInput,
  EligibleRecipient,
  EmailContent,
  EmailEventType,
  Fact,
  FeatureHistory,
  ImageRef,
  LlmCallRecord,
  NewCampaign,
  QaResult,
  Recipient,
  RecipientStatus,
  RunKind,
  RunStatus,
  SuppressionReason,
} from '../types.js';
import { contentHash, emailHash, normalizeEmail } from '../util/crypto.js';
import { updateFromAudit } from '../updates/from-audit.js';
import { LATE_INDEXES_SQL, MIGRATIONS, SCHEMA_SQL, SCHEMA_VERSION } from './schema.js';

type Row = Record<string, unknown>;

const nowIso = (): string => new Date().toISOString();
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(v ?? 0));
function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== 'string' || v === '') return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
const placeholders = (values: readonly unknown[]): string => values.map(() => '?').join(', ');

/** Statuses that hold the week's slot: a new weekly draft is skipped while one of these exists. */
export const OPEN_STATUSES: readonly CampaignStatus[] = ['pending_approval', 'approved', 'sending', 'paused'];
/** Statuses whose content may still change. Editing clears any approval request. */
export const EDITABLE_STATUSES: readonly CampaignStatus[] = ['draft', 'blocked', 'pending_approval'];
/** Statuses that count as "this feature went to this segment". */
const FEATURED_STATUSES: readonly CampaignStatus[] = ['approved', 'sending', 'paused', 'sent'];
/**
 * Campaigns that count as featured: approved or later, or cancelled after some emails went out.
 * Used with the table alias "c".
 */
const FEATURED_WHERE = `(c.status IN (${FEATURED_STATUSES.map((st) => `'${st}'`).join(', ')})
  OR EXISTS (SELECT 1 FROM recipients r WHERE r.campaign_id = c.id AND r.status = 'sent'))`;
/** One person in email_events: the contact, else the address hash, else the row itself. */
const PERSON_KEY = 'COALESCE(CAST(e.contact_id AS TEXT), e.email_hash, CAST(e.id AS TEXT))';

export type CampaignPatch = Partial<{
  approvalRequestedAt: string | null;
  expiresAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  decisionNote: string | null;
  sendAt: string | null;
  nextWaveAt: string | null;
  sentAt: string | null;
  pausedReason: string | null;
}>;

const PATCH_COLUMNS: Record<keyof CampaignPatch, string> = {
  approvalRequestedAt: 'approval_requested_at',
  expiresAt: 'expires_at',
  approvedAt: 'approved_at',
  approvedBy: 'approved_by',
  decisionNote: 'decision_note',
  sendAt: 'send_at',
  nextWaveAt: 'next_wave_at',
  sentAt: 'sent_at',
  pausedReason: 'paused_reason',
};

const EMPTY_QA: QaResult = { verdict: 'block', checks: [], ai: null, checkedAt: '' };

function mapContact(r: Row): Contact {
  return {
    id: num(r.id),
    email: String(r.email),
    emailHash: String(r.email_hash),
    name: str(r.name),
    company: str(r.company),
    role: str(r.role),
    segment: String(r.segment),
    country: str(r.country),
    source: str(r.source),
    lastActivityAt: str(r.last_activity_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapConsent(r: Row): ConsentRecord {
  return {
    contactId: num(r.contact_id),
    status: String(r.status) as ConsentStatus,
    noticeVersion: str(r.notice_version),
    wording: str(r.wording),
    method: str(r.method) as ConsentMethod | null,
    where: str(r.where_text),
    consentedAt: str(r.consented_at),
    ip: str(r.ip),
    userAgent: str(r.user_agent),
    proof: str(r.proof),
    topics: parseJson<string[]>(r.topics, []),
    withdrawnAt: str(r.withdrawn_at),
    withdrawalMethod: str(r.withdrawal_method),
    updatedAt: String(r.updated_at),
  };
}

function mapCampaign(r: Row): Campaign {
  return {
    id: num(r.id),
    runId: r.run_id === null || r.run_id === undefined ? null : num(r.run_id),
    featureId: String(r.feature_id),
    segment: String(r.segment),
    status: String(r.status) as CampaignStatus,
    subject: String(r.subject),
    preheader: String(r.preheader),
    paragraphs: parseJson<string[]>(r.paragraphs, []),
    linkText: String(r.link_text),
    linkUrl: String(r.link_url),
    image: parseJson<ImageRef | null>(r.image, null),
    facts: parseJson<Fact[]>(r.facts, []),
    claimMap: parseJson<ClaimLink[]>(r.claim_map, []),
    qa: parseJson<QaResult>(r.qa, EMPTY_QA),
    writer: String(r.writer),
    contentHash: String(r.content_hash),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    approvalRequestedAt: str(r.approval_requested_at),
    expiresAt: str(r.expires_at),
    approvedAt: str(r.approved_at),
    approvedBy: str(r.approved_by),
    decisionNote: str(r.decision_note),
    sendAt: str(r.send_at),
    nextWaveAt: str(r.next_wave_at),
    sentAt: str(r.sent_at),
    pausedReason: str(r.paused_reason),
  };
}

function mapRecipient(r: Row): Recipient {
  return {
    campaignId: num(r.campaign_id),
    contactId: num(r.contact_id),
    email: String(r.email),
    firstName: str(r.first_name),
    consentAt: str(r.consent_at),
    wave: num(r.wave) === 2 ? 2 : 1,
    status: String(r.status) as RecipientStatus,
    attempts: num(r.attempts),
    messageId: str(r.message_id),
    error: str(r.error),
    sentAt: str(r.sent_at),
    localDay: str(r.local_day),
    claimedAt: str(r.claimed_at),
  };
}

/**
 * The database holds contact details, so only its owner may read it. A missing folder is created
 * 0700 and a missing file 0600 before SQLite opens it (SQLite gives its -wal and -shm files the
 * mode of the main file). An existing folder is left as it is.
 */
function createPrivateFile(path: string): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
}

/** An older database file (and its -wal and -shm files) may be readable by others: make it 0600. */
function restrictFiles(path: string): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      if (existsSync(file)) chmodSync(file, 0o600);
    } catch {
      // Owned by another user, so not ours to change; SETUP.md says how the files should be set.
    }
  }
}

/** Brings an older database up to SCHEMA_SQL: adds missing columns, then the indexes on them. */
function migrate(db: Database.Database): void {
  for (const m of MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${m.table})`).all() as Row[];
    if (!columns.some((c) => c.name === m.column)) db.exec(m.sql);
  }
  db.exec(LATE_INDEXES_SQL);
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    'schema_version',
    String(SCHEMA_VERSION),
  );
}

/**
 * All database access. Synchronous (better-sqlite3), one connection per process,
 * WAL mode so the web server, scheduler and CLI can share one file.
 */
export class Store {
  private constructor(readonly db: Database.Database) {}

  static open(path: string): Store {
    const onDisk = path !== ':memory:';
    if (onDisk) createPrivateFile(path);
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.exec(SCHEMA_SQL);
    migrate(db);
    if (onDisk) restrictFiles(path);
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  /** Runs `fn` in one transaction. Nested calls become savepoints. */
  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // -------------------------------------------------------------------------
  // Meta and the "stop all sending" switch
  // -------------------------------------------------------------------------

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  }

  sendingStopped(): { stopped: boolean; reason: string | null; at: string | null } {
    const reason = this.getMeta('sending_stopped_reason');
    return { stopped: reason !== null, reason, at: this.getMeta('sending_stopped_at') };
  }

  stopAllSending(reason: string, actor: string): void {
    this.tx(() => {
      this.setMeta('sending_stopped_reason', reason);
      this.setMeta('sending_stopped_at', nowIso());
      this.audit(actor, 'sending.stop_all', null, { reason });
    });
  }

  /** Only a person may restart sending, and they must leave a note (plan section 8.3). */
  resumeAllSending(note: string, actor: string): void {
    if (!note.trim()) throw new Error('A note is required to restart sending');
    this.tx(() => {
      this.deleteMeta('sending_stopped_reason');
      this.deleteMeta('sending_stopped_at');
      this.audit(actor, 'sending.resume_all', null, { note });
    });
  }

  // -------------------------------------------------------------------------
  // Contacts and consent
  // -------------------------------------------------------------------------

  upsertContact(input: ContactInput): { id: number; created: boolean } {
    const email = normalizeEmail(input.email);
    const t = nowIso();
    return this.tx(() => {
      const existing = this.db.prepare('SELECT id FROM contacts WHERE email = ?').get(email) as Row | undefined;
      if (existing) {
        this.db
          .prepare(
            `UPDATE contacts SET name = COALESCE(?, name), company = COALESCE(?, company), role = COALESCE(?, role),
               segment = ?, country = COALESCE(?, country), source = COALESCE(?, source),
               last_activity_at = COALESCE(?, last_activity_at), updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.name ?? null,
            input.company ?? null,
            input.role ?? null,
            input.segment,
            input.country ?? null,
            input.source ?? null,
            input.lastActivityAt ?? null,
            t,
            existing.id,
          );
        return { id: num(existing.id), created: false };
      }
      const result = this.db
        .prepare(
          `INSERT INTO contacts (email, email_hash, name, company, role, segment, country, source, last_activity_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          email,
          emailHash(email),
          input.name ?? null,
          input.company ?? null,
          input.role ?? null,
          input.segment,
          input.country ?? null,
          input.source ?? null,
          input.lastActivityAt ?? null,
          t,
          t,
        );
      return { id: Number(result.lastInsertRowid), created: true };
    });
  }

  getContact(id: number): Contact | null {
    const row = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as Row | undefined;
    return row ? mapContact(row) : null;
  }

  getContactByEmail(email: string): Contact | null {
    const row = this.db.prepare('SELECT * FROM contacts WHERE email = ?').get(normalizeEmail(email)) as Row | undefined;
    return row ? mapContact(row) : null;
  }

  getConsent(contactId: number): ConsentRecord | null {
    const row = this.db.prepare('SELECT * FROM consents WHERE contact_id = ?').get(contactId) as Row | undefined;
    return row ? mapConsent(row) : null;
  }

  /**
   * Records consent. A withdrawn consent is never overwritten by an older or undated "granted"
   * (for example a re-imported spreadsheet); only a fresh consent dated after the withdrawal counts.
   * A "none" never overwrites an existing record.
   */
  setConsent(contactId: number, c: ConsentInput): 'set' | 'kept_withdrawn' | 'kept_existing' {
    return this.tx(() => {
      const current = this.getConsent(contactId);
      if (current?.status === 'withdrawn') {
        const fresh =
          c.status === 'granted' &&
          !!c.consentedAt &&
          !!current.withdrawnAt &&
          Date.parse(c.consentedAt) > Date.parse(current.withdrawnAt);
        if (!fresh) return 'kept_withdrawn';
      }
      if (current && c.status === 'none') return 'kept_existing';
      this.db
        .prepare(
          `INSERT INTO consents (contact_id, status, notice_version, wording, method, where_text, consented_at, ip, user_agent, proof, topics, withdrawn_at, withdrawal_method, updated_at)
           VALUES (@contactId, @status, @noticeVersion, @wording, @method, @where, @consentedAt, @ip, @userAgent, @proof, @topics, NULL, NULL, @t)
           ON CONFLICT(contact_id) DO UPDATE SET
             status = excluded.status, notice_version = excluded.notice_version, wording = excluded.wording,
             method = excluded.method, where_text = excluded.where_text, consented_at = excluded.consented_at,
             ip = excluded.ip, user_agent = excluded.user_agent, proof = excluded.proof, topics = excluded.topics,
             withdrawn_at = NULL, withdrawal_method = NULL, updated_at = excluded.updated_at`,
        )
        .run({
          contactId,
          status: c.status,
          noticeVersion: c.noticeVersion ?? null,
          wording: c.wording ?? null,
          method: c.method ?? null,
          where: c.where ?? null,
          consentedAt: c.consentedAt ?? null,
          ip: c.ip ?? null,
          userAgent: c.userAgent ?? null,
          proof: c.proof ?? null,
          topics: JSON.stringify(c.topics ?? []),
          t: nowIso(),
        });
      return 'set';
    });
  }

  withdrawConsent(contactId: number, method: string, at: string = nowIso()): void {
    this.db
      .prepare(
        `UPDATE consents SET status = 'withdrawn', withdrawn_at = COALESCE(withdrawn_at, ?),
           withdrawal_method = COALESCE(withdrawal_method, ?), updated_at = ?
         WHERE contact_id = ? AND status <> 'withdrawn'`,
      )
      .run(at, method, nowIso(), contactId);
  }

  /**
   * Deletes a person's contact and consent rows (a request to erase their data).
   * Their address stays on the "do not email" list as a hash only, and past send rows are scrubbed.
   */
  eraseContact(email: string, actor: string): boolean {
    const normalized = normalizeEmail(email);
    return this.tx(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO suppressions (email_hash, reason, detail, source, created_at) VALUES (?, ?, NULL, ?, ?)')
        .run(emailHash(normalized), 'erased', actor, nowIso());
      this.db.prepare("UPDATE recipients SET email = '[erased]', first_name = NULL WHERE email = ?").run(normalized);
      const row = this.db.prepare('SELECT id FROM contacts WHERE email = ?').get(normalized) as Row | undefined;
      if (!row) {
        this.db.prepare('DELETE FROM mail_threads WHERE contact_email = ?').run(normalized);
        this.audit(actor, 'contact.erase', null, { found: false });
        return false;
      }
      this.db.prepare('DELETE FROM consents WHERE contact_id = ?').run(row.id);
      // Their conversations go too, and the timeline forgets who an update was about.
      this.db.prepare('DELETE FROM mail_threads WHERE contact_id = ? OR contact_email = ?').run(row.id, normalized);
      this.db.prepare('UPDATE updates SET contact_id = NULL WHERE contact_id = ?').run(row.id);
      this.db.prepare('DELETE FROM contacts WHERE id = ?').run(row.id);
      this.audit(actor, 'contact.erase', null, { contactId: num(row.id) });
      return true;
    });
  }

  audienceSummary(): AudienceRow[] {
    const rows = this.db
      .prepare(
        `SELECT c.segment AS segment,
                COUNT(*) AS total,
                SUM(CASE WHEN cs.status = 'granted' THEN 1 ELSE 0 END) AS granted,
                SUM(CASE WHEN cs.status = 'withdrawn' THEN 1 ELSE 0 END) AS withdrawn,
                SUM(CASE WHEN cs.status IS NULL OR cs.status = 'none' THEN 1 ELSE 0 END) AS none,
                SUM(CASE WHEN s.email_hash IS NOT NULL THEN 1 ELSE 0 END) AS suppressed,
                SUM(CASE WHEN cs.status = 'granted' AND s.email_hash IS NULL THEN 1 ELSE 0 END) AS sendable
         FROM contacts c
         LEFT JOIN consents cs ON cs.contact_id = c.id
         LEFT JOIN suppressions s ON s.email_hash = c.email_hash
         GROUP BY c.segment ORDER BY c.segment`,
      )
      .all() as Row[];
    return rows.map((r) => ({
      segment: String(r.segment),
      total: num(r.total),
      granted: num(r.granted),
      withdrawn: num(r.withdrawn),
      none: num(r.none),
      suppressed: num(r.suppressed),
      sendable: num(r.sendable),
    }));
  }

  /**
   * People who may receive a campaign for `segment` now: consent granted, not on the
   * "do not email" list, not emailed in the last `minDaysBetweenEmails` days, and not waiting
   * in another open campaign. Most recently active first (they go in the first wave).
   */
  eligibleRecipients(segment: string, opts: { minDaysBetweenEmails: number; now?: Date }): EligibleRecipient[] {
    const now = opts.now ?? new Date();
    const since = new Date(now.getTime() - opts.minDaysBetweenEmails * 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT c.id AS contact_id, c.email, c.name, cs.consented_at
         FROM contacts c
         JOIN consents cs ON cs.contact_id = c.id
         WHERE c.segment = ? AND cs.status = 'granted'
           AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.email_hash = c.email_hash)
           AND NOT EXISTS (SELECT 1 FROM recipients r WHERE r.contact_id = c.id AND r.status = 'sent' AND r.sent_at >= ?)
           AND NOT EXISTS (
             SELECT 1 FROM recipients r2 JOIN campaigns k ON k.id = r2.campaign_id
             WHERE r2.contact_id = c.id AND r2.status = 'queued' AND k.status IN ('approved', 'sending', 'paused'))
         ORDER BY (c.last_activity_at IS NULL), c.last_activity_at DESC, c.id`,
      )
      .all(segment, since) as Row[];
    return rows.map((r) => ({
      contactId: num(r.contact_id),
      email: String(r.email),
      name: str(r.name),
      consentAt: str(r.consented_at),
    }));
  }

  // -------------------------------------------------------------------------
  // The "do not email" list
  // -------------------------------------------------------------------------

  /**
   * Adds an address (or its hash) to the list. Unsubscribes, complaints and "remove me" replies
   * also withdraw the person's consent. Returns true when the entry is new.
   */
  suppress(
    target: { email: string } | { hash: string },
    reason: SuppressionReason,
    detail: string | null = null,
    source: string | null = null,
  ): boolean {
    const hash = 'email' in target ? emailHash(target.email) : target.hash;
    return this.tx(() => {
      const result = this.db
        .prepare('INSERT OR IGNORE INTO suppressions (email_hash, reason, detail, source, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(hash, reason, detail, source, nowIso());
      if (reason === 'unsubscribed' || reason === 'complaint' || reason === 'remove_me_reply') {
        const contact = this.db.prepare('SELECT id FROM contacts WHERE email_hash = ?').get(hash) as Row | undefined;
        if (contact) this.withdrawConsent(num(contact.id), reason);
      }
      return result.changes > 0;
    });
  }

  /** Removes an entry. Only for fixing mistakes; the caller must log who did it and why. */
  unsuppress(email: string): boolean {
    return this.db.prepare('DELETE FROM suppressions WHERE email_hash = ?').run(emailHash(email)).changes > 0;
  }

  isSuppressed(email: string): boolean {
    return this.isSuppressedHash(emailHash(email));
  }

  isSuppressedHash(hash: string): boolean {
    return this.db.prepare('SELECT 1 FROM suppressions WHERE email_hash = ?').get(hash) !== undefined;
  }

  suppressionCounts(): Record<SuppressionReason, number> {
    const counts: Record<SuppressionReason, number> = {
      unsubscribed: 0,
      hard_bounce: 0,
      complaint: 0,
      manual: 0,
      remove_me_reply: 0,
      erased: 0,
    };
    const rows = this.db.prepare('SELECT reason, COUNT(*) AS n FROM suppressions GROUP BY reason').all() as Row[];
    for (const r of rows) counts[String(r.reason) as SuppressionReason] = num(r.n);
    return counts;
  }

  // -------------------------------------------------------------------------
  // Runs and AI calls
  // -------------------------------------------------------------------------

  startRun(kind: RunKind): number {
    const result = this.db
      .prepare("INSERT INTO runs (kind, status, started_at) VALUES (?, 'running', ?)")
      .run(kind, nowIso());
    return Number(result.lastInsertRowid);
  }

  finishRun(id: number, status: Exclude<RunStatus, 'running'>, note: string | null = null): void {
    this.db.prepare('UPDATE runs SET status = ?, note = ?, finished_at = ? WHERE id = ?').run(status, note, nowIso(), id);
  }

  addLlmCall(rec: LlmCallRecord): void {
    this.db
      .prepare(
        `INSERT INTO llm_calls (run_id, campaign_id, step, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, ok, error, input_json, output_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.runId,
        rec.campaignId,
        rec.step,
        rec.model,
        rec.inputTokens,
        rec.outputTokens,
        rec.cacheReadTokens,
        rec.cacheWriteTokens,
        rec.costUsd,
        rec.ok ? 1 : 0,
        rec.error,
        rec.input === undefined ? null : JSON.stringify(rec.input),
        rec.output === undefined ? null : JSON.stringify(rec.output),
        nowIso(),
      );
  }

  /** Links a run's AI calls to the campaign it produced. */
  linkRunToCampaign(runId: number, campaignId: number): void {
    this.db.prepare('UPDATE llm_calls SET campaign_id = ? WHERE run_id = ? AND campaign_id IS NULL').run(campaignId, runId);
  }

  runCostUsd(runId: number): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM llm_calls WHERE run_id = ?').get(runId) as Row;
    return num(row.c);
  }

  // -------------------------------------------------------------------------
  // Campaigns
  // -------------------------------------------------------------------------

  createCampaign(input: NewCampaign): Campaign {
    const t = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO campaigns (run_id, feature_id, segment, status, subject, preheader, paragraphs, link_text, link_url, image, facts, claim_map, qa, writer, content_hash, created_at, updated_at)
         VALUES (@runId, @featureId, @segment, @status, @subject, @preheader, @paragraphs, @linkText, @linkUrl, @image, @facts, @claimMap, @qa, @writer, @hash, @t, @t)`,
      )
      .run({
        runId: input.runId,
        featureId: input.featureId,
        segment: input.segment,
        status: input.status,
        subject: input.subject,
        preheader: input.preheader,
        paragraphs: JSON.stringify(input.paragraphs),
        linkText: input.linkText,
        linkUrl: input.linkUrl,
        image: input.image ? JSON.stringify(input.image) : null,
        facts: JSON.stringify(input.facts),
        claimMap: JSON.stringify(input.claimMap),
        qa: JSON.stringify(input.qa),
        writer: input.writer,
        hash: contentHash(input, input.featureId, input.segment),
        t,
      });
    return this.requireCampaign(Number(result.lastInsertRowid));
  }

  getCampaign(id: number): Campaign | null {
    const row = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) as Row | undefined;
    return row ? mapCampaign(row) : null;
  }

  requireCampaign(id: number): Campaign {
    const campaign = this.getCampaign(id);
    if (!campaign) throw new Error(`Campaign ${id} not found`);
    return campaign;
  }

  listCampaigns(opts: { status?: readonly CampaignStatus[]; limit?: number } = {}): Campaign[] {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const rows = opts.status?.length
      ? (this.db
          .prepare(`SELECT * FROM campaigns WHERE status IN (${placeholders(opts.status)}) ORDER BY id DESC LIMIT ?`)
          .all(...opts.status, limit) as Row[])
      : (this.db.prepare('SELECT * FROM campaigns ORDER BY id DESC LIMIT ?').all(limit) as Row[]);
    return rows.map(mapCampaign);
  }

  openCampaigns(): Campaign[] {
    return this.listCampaigns({ status: OPEN_STATUSES, limit: 500 });
  }

  /**
   * Replaces what readers will see (after an edit or a rewrite). Recomputes the content hash
   * and clears any approval request, so links sent for the old version stop working.
   */
  updateContent(
    id: number,
    input: {
      content: EmailContent;
      facts?: Fact[];
      claimMap?: ClaimLink[];
      qa: QaResult;
      writer: string;
      status: 'draft' | 'blocked';
    },
  ): Campaign {
    const current = this.requireCampaign(id);
    if (!EDITABLE_STATUSES.includes(current.status)) {
      throw new Error(`Campaign ${id} is ${current.status}; only a draft, blocked or pending campaign can be edited`);
    }
    const c = input.content;
    const result = this.db
      .prepare(
        `UPDATE campaigns SET status = @status, subject = @subject, preheader = @preheader, paragraphs = @paragraphs,
           link_text = @linkText, link_url = @linkUrl, image = @image, facts = @facts, claim_map = @claimMap,
           qa = @qa, writer = @writer, content_hash = @hash, approval_requested_at = NULL, expires_at = NULL,
           updated_at = @t
         WHERE id = @id AND status IN ('draft', 'blocked', 'pending_approval')`,
      )
      .run({
        id,
        status: input.status,
        subject: c.subject,
        preheader: c.preheader,
        paragraphs: JSON.stringify(c.paragraphs),
        linkText: c.linkText,
        linkUrl: c.linkUrl,
        image: c.image ? JSON.stringify(c.image) : null,
        facts: JSON.stringify(input.facts ?? current.facts),
        claimMap: JSON.stringify(input.claimMap ?? current.claimMap),
        qa: JSON.stringify(input.qa),
        writer: input.writer,
        hash: contentHash(c, current.featureId, current.segment),
        t: nowIso(),
      });
    if (result.changes !== 1) throw new Error(`Campaign ${id} changed status while it was being edited`);
    return this.requireCampaign(id);
  }

  /**
   * Moves a campaign to `to` only if it is currently in one of `from` (compare-and-set),
   * so two processes can never both approve, start or finish the same campaign.
   */
  transition(id: number, from: readonly CampaignStatus[], to: CampaignStatus, patch: CampaignPatch = {}): boolean {
    const sets = ['status = ?', 'updated_at = ?'];
    const params: unknown[] = [to, nowIso()];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const column = PATCH_COLUMNS[key as keyof CampaignPatch];
      if (!column) throw new Error(`Unknown campaign field: ${key}`);
      sets.push(`${column} = ?`);
      params.push(value);
    }
    const result = this.db
      .prepare(`UPDATE campaigns SET ${sets.join(', ')} WHERE id = ? AND status IN (${placeholders(from)})`)
      .run(...params, id, ...from);
    return result.changes === 1;
  }

  /** Updates timestamps and notes without changing the status. */
  updateCampaign(id: number, patch: CampaignPatch): void {
    const sets = ['updated_at = ?'];
    const params: unknown[] = [nowIso()];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const column = PATCH_COLUMNS[key as keyof CampaignPatch];
      if (!column) throw new Error(`Unknown campaign field: ${key}`);
      sets.push(`${column} = ?`);
      params.push(value);
    }
    this.db.prepare(`UPDATE campaigns SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }

  /** When each feature last went to each segment (a campaign cancelled after it started sending counts). */
  lastFeatured(): FeatureHistory[] {
    const rows = this.db
      .prepare(
        `SELECT feature_id, segment,
                MAX(COALESCE(c.sent_at,
                             (SELECT MAX(r.sent_at) FROM recipients r WHERE r.campaign_id = c.id AND r.status = 'sent'),
                             c.approved_at, c.created_at)) AS at
         FROM campaigns c WHERE ${FEATURED_WHERE}
         GROUP BY feature_id, segment`,
      )
      .all() as Row[];
    return rows.map((r) => ({ featureId: String(r.feature_id), segment: String(r.segment), at: String(r.at) }));
  }

  /** Segment of the most recent approved or sent campaign, so segments can alternate week by week. */
  lastSegment(): string | null {
    const row = this.db.prepare(`SELECT segment FROM campaigns c WHERE ${FEATURED_WHERE} ORDER BY id DESC LIMIT 1`).get() as
      | Row
      | undefined;
    return row ? String(row.segment) : null;
  }

  recentSubjects(limit = 10): string[] {
    const rows = this.db
      .prepare(`SELECT subject FROM campaigns c WHERE ${FEATURED_WHERE} ORDER BY id DESC LIMIT ?`)
      .all(limit) as Row[];
    return rows.map((r) => String(r.subject));
  }

  // -------------------------------------------------------------------------
  // Recipients and sending
  // -------------------------------------------------------------------------

  insertRecipients(
    campaignId: number,
    rows: ReadonlyArray<{ contactId: number; email: string; firstName: string | null; consentAt: string | null; wave: 1 | 2 }>,
  ): number {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO recipients (campaign_id, contact_id, email, first_name, consent_at, wave, status)
       VALUES (?, ?, ?, ?, ?, ?, 'queued')`,
    );
    return this.tx(() =>
      rows.reduce(
        (count, r) =>
          count + stmt.run(campaignId, r.contactId, normalizeEmail(r.email), r.firstName, r.consentAt, r.wave).changes,
        0,
      ),
    );
  }

  /** Queued recipients (not claimed by a send in progress) of waves up to `uptoWave`, first wave first. */
  queuedRecipients(campaignId: number, uptoWave: 1 | 2, limit: number): Recipient[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM recipients WHERE campaign_id = ? AND status = 'queued' AND claimed_at IS NULL AND wave <= ?
         ORDER BY wave, rowid LIMIT ?`,
      )
      .all(campaignId, uptoWave, Math.max(0, limit)) as Row[];
    return rows.map(mapRecipient);
  }

  countQueued(campaignId: number, wave?: 1 | 2): number {
    const base = "SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND status = 'queued' AND claimed_at IS NULL";
    const row = (
      wave === undefined ? this.db.prepare(base).get(campaignId) : this.db.prepare(`${base} AND wave = ?`).get(campaignId, wave)
    ) as Row;
    return num(row.n);
  }

  /**
   * Starts a sending day: the first `probe` queued recipients (most recently active first) become
   * wave 1, the day's probe; everyone else waits in wave 2.
   */
  assignDayWaves(campaignId: number, probe: number): void {
    this.db
      .prepare(
        `UPDATE recipients SET wave = CASE WHEN rowid IN (
           SELECT rowid FROM recipients WHERE campaign_id = @id AND status = 'queued' AND claimed_at IS NULL
           ORDER BY wave, rowid LIMIT @probe) THEN 1 ELSE 2 END
         WHERE campaign_id = @id AND status = 'queued'`,
      )
      .run({ id: campaignId, probe: Math.max(0, Math.floor(probe)) });
  }

  /**
   * Marks a queued recipient as being sent right now, in its own committed write, before the
   * email goes to the mail server. Returns false if the row is not queued or is already claimed.
   */
  claimRecipient(campaignId: number, contactId: number, at: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE recipients SET claimed_at = ? WHERE campaign_id = ? AND contact_id = ? AND status = 'queued' AND claimed_at IS NULL`,
      )
      .run(at, campaignId, contactId);
    return result.changes === 1;
  }

  /** Gives a claim back without counting an attempt (the mail server was never reached for this person). */
  releaseClaim(campaignId: number, contactId: number): void {
    this.db
      .prepare("UPDATE recipients SET claimed_at = NULL WHERE campaign_id = ? AND contact_id = ? AND status = 'queued'")
      .run(campaignId, contactId);
  }

  /** Recipients still claimed: their send started but its result was never recorded. */
  claimedRecipients(): Recipient[] {
    const rows = this.db
      .prepare("SELECT * FROM recipients WHERE claimed_at IS NOT NULL AND status = 'queued' ORDER BY campaign_id, rowid")
      .all() as Row[];
    return rows.map(mapRecipient);
  }

  /**
   * A claimed recipient whose result is unknown counts as sent (at the time of the claim), so
   * nobody gets the email twice; the error column says it is unconfirmed.
   */
  markPossiblySent(campaignId: number, contactId: number, localDay: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE recipients SET status = 'sent', attempts = attempts + 1, sent_at = claimed_at, local_day = ?, claimed_at = NULL,
           error = 'Possibly sent: the send started but its result was never recorded'
         WHERE campaign_id = ? AND contact_id = ? AND status = 'queued' AND claimed_at IS NOT NULL`,
      )
      .run(localDay, campaignId, contactId);
    return result.changes === 1;
  }

  markSent(campaignId: number, contactId: number, messageId: string, localDay: string): void {
    this.db
      .prepare(
        `UPDATE recipients SET status = 'sent', attempts = attempts + 1, message_id = ?, sent_at = ?, local_day = ?, error = NULL,
           claimed_at = NULL
         WHERE campaign_id = ? AND contact_id = ? AND status = 'queued'`,
      )
      .run(messageId, nowIso(), localDay, campaignId, contactId);
  }

  /** Records a failed attempt. Returns 'failed' when it will not be retried. */
  markFailed(
    campaignId: number,
    contactId: number,
    error: string,
    opts: { permanent: boolean; maxAttempts: number },
  ): 'requeued' | 'failed' {
    return this.tx(() => {
      const row = this.db
        .prepare('SELECT attempts FROM recipients WHERE campaign_id = ? AND contact_id = ?')
        .get(campaignId, contactId) as Row | undefined;
      const attempts = num(row?.attempts) + 1;
      const final = opts.permanent || attempts >= opts.maxAttempts;
      this.db
        .prepare(
          `UPDATE recipients SET status = ?, attempts = ?, error = ?, claimed_at = NULL
           WHERE campaign_id = ? AND contact_id = ? AND status = 'queued'`,
        )
        .run(final ? 'failed' : 'queued', attempts, error.slice(0, 500), campaignId, contactId);
      return final ? 'failed' : 'requeued';
    });
  }

  markSkipped(campaignId: number, contactId: number, reason: string): void {
    this.db
      .prepare("UPDATE recipients SET status = 'skipped', error = ? WHERE campaign_id = ? AND contact_id = ? AND status = 'queued'")
      .run(reason.slice(0, 500), campaignId, contactId);
  }

  /** Emails sent on a local calendar day, across all campaigns (for daily caps). */
  sentOnLocalDay(localDay: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM recipients WHERE status = 'sent' AND local_day = ?")
      .get(localDay) as Row;
    return num(row.n);
  }

  /** Number of distinct local days on which anything was sent (for the warm-up plan). */
  sendingDaysCount(): number {
    const row = this.db
      .prepare("SELECT COUNT(DISTINCT local_day) AS n FROM recipients WHERE status = 'sent' AND local_day IS NOT NULL")
      .get() as Row;
    return num(row.n);
  }

  findRecipientByMessageId(messageId: string): Recipient | null {
    const row = this.db.prepare('SELECT * FROM recipients WHERE message_id = ? LIMIT 1').get(messageId) as Row | undefined;
    return row ? mapRecipient(row) : null;
  }

  findLatestSentRecipientByEmail(email: string): Recipient | null {
    const row = this.db
      .prepare("SELECT * FROM recipients WHERE email = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1")
      .get(normalizeEmail(email)) as Row | undefined;
    return row ? mapRecipient(row) : null;
  }

  campaignStats(campaignId: number): CampaignStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
                SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
         FROM recipients WHERE campaign_id = ?`,
      )
      .get(campaignId) as Row;
    const events = this.db
      .prepare(
        `SELECT type, COUNT(*) AS n,
                COUNT(DISTINCT COALESCE(CAST(contact_id AS TEXT), email_hash, CAST(id AS TEXT))) AS u
         FROM email_events WHERE campaign_id = ? GROUP BY type`,
      )
      .all(campaignId) as Row[];
    const ev = (type: EmailEventType): { n: number; u: number } => {
      const row = events.find((e) => e.type === type);
      return { n: num(row?.n), u: num(row?.u) };
    };
    return {
      total: num(r.total),
      queued: num(r.queued),
      sent: num(r.sent),
      failed: num(r.failed),
      skipped: num(r.skipped),
      hardBounces: ev('hard_bounce').u,
      complaints: ev('complaint').u,
      unsubscribes: ev('unsubscribe').u,
      clicks: ev('click').n,
      uniqueClicks: ev('click').u,
    };
  }

  /**
   * Emails sent and people who complained in the 30 days before `now` (account-wide limit).
   * A person counts once, however many complaint notices arrive for them.
   */
  complaintStats30d(now: Date = new Date()): { sent: number; complaints: number } {
    const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const sent = this.db
      .prepare("SELECT COUNT(*) AS n FROM recipients WHERE status = 'sent' AND sent_at >= ?")
      .get(since) as Row;
    const complaints = this.db
      .prepare(`SELECT COUNT(DISTINCT ${PERSON_KEY}) AS n FROM email_events e WHERE e.type = 'complaint' AND e.created_at >= ?`)
      .get(since) as Row;
    return { sent: num(sent.n), complaints: num(complaints.n) };
  }

  /** People whose first complaint arrived after `sinceIso` (a repeat notice for the same person is not new). */
  newComplaintsSince(sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT ${PERSON_KEY}) AS n FROM email_events e
         WHERE e.type = 'complaint' AND e.created_at > @since
           AND NOT EXISTS (
             SELECT 1 FROM email_events p WHERE p.type = 'complaint' AND p.created_at <= @since
               AND COALESCE(CAST(p.contact_id AS TEXT), p.email_hash, CAST(p.id AS TEXT)) = ${PERSON_KEY})`,
      )
      .get({ since: sinceIso }) as Row;
    return num(row.n);
  }

  /** Finished or cancelled campaigns that sent email since `sinceIso`: late bounces and complaints still count. */
  recentlyFinishedCampaigns(sinceIso: string): Campaign[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM campaigns c WHERE c.status IN ('sent', 'cancelled')
           AND EXISTS (SELECT 1 FROM recipients r WHERE r.campaign_id = c.id AND r.status = 'sent' AND r.sent_at >= ?)
         ORDER BY c.id`,
      )
      .all(sinceIso) as Row[];
    return rows.map(mapCampaign);
  }

  /** Campaigns, in any status, that sent at least one email from `fromIso` to `toIso` (both included). */
  campaignIdsSentBetween(fromIso: string, toIso: string): number[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT campaign_id FROM recipients WHERE status = 'sent' AND sent_at >= ? AND sent_at <= ? ORDER BY campaign_id`,
      )
      .all(fromIso, toIso) as Row[];
    return rows.map((r) => num(r.campaign_id));
  }

  /**
   * Records an SNS MessageId. Returns false when it was seen before: SNS may deliver a message more
   * than once. Ids older than 30 days are forgotten.
   */
  rememberSnsMessage(messageId: string, at: Date = new Date()): boolean {
    const cutoff = new Date(at.getTime() - 30 * 86_400_000).toISOString();
    this.db.prepare('DELETE FROM sns_messages WHERE received_at < ?').run(cutoff);
    const result = this.db
      .prepare('INSERT OR IGNORE INTO sns_messages (message_id, received_at) VALUES (?, ?)')
      .run(messageId, at.toISOString());
    return result.changes === 1;
  }

  // -------------------------------------------------------------------------
  // Events and the audit trail
  // -------------------------------------------------------------------------

  addEvent(e: {
    campaignId?: number | null;
    contactId?: number | null;
    email?: string | null;
    emailHash?: string | null;
    type: EmailEventType;
    detail?: string | null;
  }): void {
    const hash = e.emailHash ?? (e.email ? emailHash(e.email) : null);
    this.db
      .prepare('INSERT INTO email_events (campaign_id, contact_id, email_hash, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.campaignId ?? null, e.contactId ?? null, hash, e.type, e.detail ?? null, nowIso());
  }

  /** Has this contact already clicked this campaign's link? (for unique-click counting) */
  hasClicked(campaignId: number, contactId: number): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM email_events WHERE campaign_id = ? AND contact_id = ? AND type = 'click' LIMIT 1")
        .get(campaignId, contactId) !== undefined
    );
  }

  /** Records who did what, and mirrors it into the updates timeline. Returns the entry's id. */
  audit(actor: string, action: string, campaignId: number | null = null, detail: unknown = null): number {
    const createdAt = nowIso();
    const result = this.db
      .prepare('INSERT INTO audit_log (actor, action, campaign_id, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(actor, action, campaignId, detail === null ? null : JSON.stringify(detail), createdAt);
    const id = Number(result.lastInsertRowid);
    updateFromAudit(this, { id, actor, action, campaignId, detail, createdAt });
    return id;
  }

  auditLog(opts: { campaignId?: number; limit?: number } = {}): AuditEntry[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    const rows = (
      opts.campaignId === undefined
        ? this.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit)
        : this.db.prepare('SELECT * FROM audit_log WHERE campaign_id = ? ORDER BY id DESC LIMIT ?').all(opts.campaignId, limit)
    ) as Row[];
    return rows.map((r) => ({
      id: num(r.id),
      actor: String(r.actor),
      action: String(r.action),
      campaignId: r.campaign_id === null ? null : num(r.campaign_id),
      detail: parseJson<unknown>(r.detail, null),
      createdAt: String(r.created_at),
    }));
  }
}
