import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/db/store.js';
import { applyDeliveryReport, readDeliveryReport } from '../src/inbox/bounces.js';
import { matchIncoming } from '../src/inbox/match.js';
import { parseMail } from '../src/inbox/parse.js';
import { SCHEMA_SQL as V1_SQL } from './fixtures/schema-v1.js';
import { CAMPAIGN_MESSAGE_ID, rawBounce, rawReply } from './helpers/inbox.js';

const NEW_TABLES = [
  'settings', 'users', 'sessions', 'features', 'updates', 'update_reads', 'mail_threads', 'mail_messages',
  'oauth_clients', 'oauth_requests', 'oauth_grants', 'oauth_codes', 'oauth_tokens', 'push_subscriptions', 'demo_rows',
];

describe('schema upgrade', () => {
  it('opens a version 1 database file, adds every new table and keeps the old rows', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'emailagent-upgrade-')), 'outreach.db');
    const v1 = new Database(path);
    v1.exec(V1_SQL);
    v1.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '2')").run();
    const now = new Date().toISOString();
    v1.prepare('INSERT INTO contacts (email, email_hash, segment, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('meera@example.org', 'hash-1', 'fashion', now, now);
    v1.close();

    const store = Store.open(path);
    const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);
    for (const t of NEW_TABLES) expect(tables).toContain(t);
    expect(store.getMeta('schema_version')).toBe('3');
    expect(store.getContactByEmail('meera@example.org')?.segment).toBe('fashion');
    store.audit('cli', 'contact.erase', null, {});
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM updates').get() as { n: number }).n).toBe(1);
    store.close();
  });

  it('matches a reply and a bounce report to a weekly email that version 1 sent, and counts it', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'emailagent-upgrade-')), 'outreach.db');
    const v1 = new Database(path);
    v1.exec(V1_SQL);
    v1.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '2')").run();
    const now = '2026-12-07T05:30:00.000Z';
    const contact = Number(v1.prepare('INSERT INTO contacts (email, email_hash, segment, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('meera@example.net', 'hash-1', 'fashion', now, now).lastInsertRowid);
    const campaign = Number(
      v1
        .prepare(
          `INSERT INTO campaigns (feature_id, segment, status, subject, preheader, paragraphs, link_text, link_url, qa, writer, content_hash, created_at, updated_at)
           VALUES ('fabric-library', 'fashion', 'sent', 'Find any fabric', 'Search by colour', '["One."]', 'Open it', 'https://www.example.com/fabrics', '{}', 'offline-template', 'hash', ?, ?)`,
        )
        .run(now, now).lastInsertRowid,
    );
    v1.prepare("INSERT INTO recipients (campaign_id, contact_id, email, wave, status, message_id, sent_at, local_day) VALUES (?, ?, 'meera@example.net', 1, 'sent', ?, ?, '2026-12-07')").run(
      campaign,
      contact,
      CAMPAIGN_MESSAGE_ID,
      now,
    );
    v1.close();

    const store = Store.open(path);
    const reply = await parseMail(Buffer.from(rawReply({ text: 'Tell me more' })));
    const match = matchIncoming(store, reply);
    expect(match).toMatchObject({ kind: 'campaign', recipient: { campaignId: campaign, contactId: contact } });
    const report = readDeliveryReport((await parseMail(Buffer.from(rawBounce({ recipient: 'meera@example.net', status: '5.1.1', originalMessageId: CAMPAIGN_MESSAGE_ID })))).reportText);
    expect(report && applyDeliveryReport(store, report)).toBe('hard');
    expect(store.campaignStats(campaign).hardBounces).toBe(1);
    store.close();
  });
});
