/** SQLite schema. Kept as a string so the built package needs no extra files. */
export const SCHEMA_VERSION = 2;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id               INTEGER PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE,
  email_hash       TEXT NOT NULL UNIQUE,
  name             TEXT,
  company          TEXT,
  role             TEXT,
  segment          TEXT NOT NULL,
  country          TEXT,
  source           TEXT,
  last_activity_at TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS contacts_segment ON contacts(segment);

-- One consent record per person (plan section 5.3).
CREATE TABLE IF NOT EXISTS consents (
  contact_id        INTEGER PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  status            TEXT NOT NULL CHECK (status IN ('granted', 'withdrawn', 'none')),
  notice_version    TEXT,
  wording           TEXT,
  method            TEXT CHECK (method IS NULL OR method IN ('form', 'written_reply', 'other')),
  where_text        TEXT,
  consented_at      TEXT,
  ip                TEXT,
  user_agent        TEXT,
  proof             TEXT,
  topics            TEXT NOT NULL DEFAULT '[]',
  withdrawn_at      TEXT,
  withdrawal_method TEXT,
  updated_at        TEXT NOT NULL
);

-- The "do not email" list. Keyed by a hash so it can outlive an erased contact.
CREATE TABLE IF NOT EXISTS suppressions (
  email_hash TEXT PRIMARY KEY,
  reason     TEXT NOT NULL CHECK (reason IN ('unsubscribed', 'hard_bounce', 'complaint', 'manual', 'remove_me_reply', 'erased')),
  detail     TEXT,
  source     TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,
  status      TEXT NOT NULL,
  note        TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id                 INTEGER PRIMARY KEY,
  run_id             INTEGER REFERENCES runs(id),
  campaign_id        INTEGER,
  step               TEXT NOT NULL,
  model              TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           REAL NOT NULL DEFAULT 0,
  ok                 INTEGER NOT NULL,
  error              TEXT,
  input_json         TEXT,
  output_json        TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS llm_calls_run ON llm_calls(run_id);

CREATE TABLE IF NOT EXISTS campaigns (
  id                    INTEGER PRIMARY KEY,
  run_id                INTEGER REFERENCES runs(id),
  feature_id            TEXT NOT NULL,
  segment               TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('draft', 'blocked', 'pending_approval', 'approved', 'sending', 'paused', 'sent', 'rejected', 'expired', 'cancelled', 'failed')),
  subject               TEXT NOT NULL,
  preheader             TEXT NOT NULL,
  paragraphs            TEXT NOT NULL,
  link_text             TEXT NOT NULL,
  link_url              TEXT NOT NULL,
  image                 TEXT,
  facts                 TEXT NOT NULL DEFAULT '[]',
  claim_map             TEXT NOT NULL DEFAULT '[]',
  qa                    TEXT NOT NULL,
  writer                TEXT NOT NULL,
  content_hash          TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  approval_requested_at TEXT,
  expires_at            TEXT,
  approved_at           TEXT,
  approved_by           TEXT,
  decision_note         TEXT,
  send_at               TEXT,
  next_wave_at          TEXT,
  sent_at               TEXT,
  paused_reason         TEXT
);
CREATE INDEX IF NOT EXISTS campaigns_status ON campaigns(status);

-- Recipients are locked when a person approves the campaign.
CREATE TABLE IF NOT EXISTS recipients (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  contact_id  INTEGER NOT NULL,
  email       TEXT NOT NULL,
  first_name  TEXT,
  consent_at  TEXT,
  wave        INTEGER NOT NULL CHECK (wave IN (1, 2)),
  status      TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  message_id  TEXT,
  error       TEXT,
  sent_at     TEXT,
  local_day   TEXT,
  -- Set just before the email is handed to the mail server, cleared once the result is recorded.
  -- A row still claimed at the next tick may have been sent, so it is never sent again.
  claimed_at  TEXT,
  PRIMARY KEY (campaign_id, contact_id)
);
CREATE INDEX IF NOT EXISTS recipients_queue ON recipients(campaign_id, status, wave);
CREATE INDEX IF NOT EXISTS recipients_day ON recipients(local_day, status);
CREATE INDEX IF NOT EXISTS recipients_message ON recipients(message_id);
CREATE INDEX IF NOT EXISTS recipients_contact ON recipients(contact_id, status);

CREATE TABLE IF NOT EXISTS email_events (
  id          INTEGER PRIMARY KEY,
  campaign_id INTEGER,
  contact_id  INTEGER,
  email_hash  TEXT,
  type        TEXT NOT NULL CHECK (type IN ('hard_bounce', 'soft_bounce', 'complaint', 'delivery', 'unsubscribe', 'click')),
  detail      TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS email_events_campaign ON email_events(campaign_id, type);
CREATE INDEX IF NOT EXISTS email_events_type_time ON email_events(type, created_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  campaign_id INTEGER,
  detail      TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_campaign ON audit_log(campaign_id);

-- SNS delivers at least once: each MessageId is handled once (kept 30 days).
CREATE TABLE IF NOT EXISTS sns_messages (
  message_id  TEXT PRIMARY KEY,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sns_messages_time ON sns_messages(received_at);
`;

/** Runs after SCHEMA_SQL: what an older database needs to match it. */
export const MIGRATIONS: ReadonlyArray<{ table: string; column: string; sql: string }> = [
  { table: 'recipients', column: 'claimed_at', sql: 'ALTER TABLE recipients ADD COLUMN claimed_at TEXT' },
];

/** Indexes on columns a migration may have added, so they run after the migrations. */
export const LATE_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS recipients_claimed ON recipients(claimed_at) WHERE claimed_at IS NOT NULL;
`;
