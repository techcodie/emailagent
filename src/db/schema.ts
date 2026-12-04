/** SQLite schema. Kept as a string so the built package needs no extra files. */
export const SCHEMA_VERSION = 3;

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
-- Version 2: settings edited in the app, people who sign in, features in the database,
-- the updates timeline, the inbox, Claude connectors and push. All IF NOT EXISTS, so a
-- version 1 database upgrades when it is opened.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, secret INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, updated_by TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','approver','viewer')),
  password_hash TEXT, receives_approvals INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  invite_token_hash TEXT UNIQUE, invite_expires_at TEXT, last_login_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS features (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('live','beta','hidden')),
  audience TEXT NOT NULL DEFAULT '[]', priority INTEGER NOT NULL DEFAULT 1, angle_hint TEXT,
  images TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('yaml','app','discovered','demo')),
  position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS updates (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, href TEXT,
  tone TEXT NOT NULL CHECK (tone IN ('neutral','good','attention','problem')), actor TEXT,
  campaign_id INTEGER, thread_id INTEGER, contact_id INTEGER, label TEXT,
  dedupe_key TEXT UNIQUE, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS updates_campaign ON updates(campaign_id);
CREATE INDEX IF NOT EXISTS updates_thread ON updates(thread_id);
CREATE INDEX IF NOT EXISTS updates_contact ON updates(contact_id);

CREATE TABLE IF NOT EXISTS update_reads (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS mail_threads (
  id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  contact_email TEXT NOT NULL, campaign_id INTEGER, subject TEXT NOT NULL,
  label TEXT CHECK (label IS NULL OR label IN ('interested','question','wants_call','not_interested',
    'unsubscribe_request','out_of_office','auto_reply_or_bounce','other')),
  summary TEXT, needs_reply INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1,
  done INTEGER NOT NULL DEFAULT 0, suggestion TEXT,
  last_message_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mail_threads_list ON mail_threads(done, last_message_at);
CREATE INDEX IF NOT EXISTS mail_threads_contact ON mail_threads(contact_email);

CREATE TABLE IF NOT EXISTS mail_messages (
  id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES mail_threads(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  kind TEXT NOT NULL CHECK (kind IN ('campaign','reply','bounce','auto')),
  message_id TEXT UNIQUE, in_reply_to TEXT, refs TEXT NOT NULL DEFAULT '[]',
  from_email TEXT NOT NULL, from_name TEXT, to_json TEXT NOT NULL DEFAULT '[]', subject TEXT NOT NULL,
  text_body TEXT NOT NULL, html_safe TEXT, has_remote_images INTEGER NOT NULL DEFAULT 0,
  label TEXT, summary TEXT, triage_by TEXT CHECK (triage_by IS NULL OR triage_by IN ('claude','rules')),
  imap_uid INTEGER, sent_by TEXT, sent_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mail_messages_thread ON mail_messages(thread_id, sent_at);

CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY, secret_hash TEXT, auth_method TEXT NOT NULL
    CHECK (auth_method IN ('none','client_secret_post','client_secret_basic')),
  name TEXT NOT NULL, uri TEXT, redirect_uris TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE TABLE IF NOT EXISTS oauth_requests (
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL, state TEXT, code_challenge TEXT NOT NULL, scope TEXT NOT NULL,
  resource TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id INTEGER PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, scope TEXT NOT NULL,
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY, grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, resource TEXT,
  expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY, grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access','refresh')), expires_at TEXT NOT NULL,
  used_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created_at TEXT NOT NULL, last_ok_at TEXT, failures INTEGER NOT NULL DEFAULT 0);

-- Rows created by demo data, so "Remove demo data" deletes exactly those.
CREATE TABLE IF NOT EXISTS demo_rows (tbl TEXT NOT NULL, row_key TEXT NOT NULL, PRIMARY KEY (tbl, row_key));
`;

/** Runs after SCHEMA_SQL: what an older database needs to match it. */
export const MIGRATIONS: ReadonlyArray<{ table: string; column: string; sql: string }> = [
  { table: 'recipients', column: 'claimed_at', sql: 'ALTER TABLE recipients ADD COLUMN claimed_at TEXT' },
];

/** Indexes on columns a migration may have added, so they run after the migrations. */
export const LATE_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS recipients_claimed ON recipients(claimed_at) WHERE claimed_at IS NOT NULL;
`;
