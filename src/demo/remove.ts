/**
 * "Remove demo data": deletes exactly the rows the seeder listed in `demo_rows` (and anything
 * hanging off them, such as an approval given in the demo), children before parents, then
 * switches demo mode off so the wizard opens at the company step.
 */
import type { Runtime } from '../runtime.js';

const IDS = (tbl: string): string => `(SELECT CAST(row_key AS INTEGER) FROM demo_rows WHERE tbl = '${tbl}')`;
const KEYS = (tbl: string): string => `(SELECT row_key FROM demo_rows WHERE tbl = '${tbl}')`;

/** In order: things that point at campaigns, threads and contacts go first. */
const STEPS: readonly string[] = [
  `DELETE FROM updates WHERE id IN ${IDS('updates')} OR campaign_id IN ${IDS('campaigns')} OR thread_id IN ${IDS('mail_threads')} OR contact_id IN ${IDS('contacts')}`,
  `DELETE FROM mail_messages WHERE id IN ${IDS('mail_messages')} OR thread_id IN ${IDS('mail_threads')}
     OR thread_id IN (SELECT id FROM mail_threads WHERE contact_id IN ${IDS('contacts')})`,
  `DELETE FROM mail_threads WHERE id IN ${IDS('mail_threads')} OR contact_id IN ${IDS('contacts')}`,
  `DELETE FROM email_events WHERE id IN ${IDS('email_events')} OR campaign_id IN ${IDS('campaigns')}`,
  `DELETE FROM recipients WHERE campaign_id IN ${IDS('campaigns')}`,
  `DELETE FROM llm_calls WHERE campaign_id IN ${IDS('campaigns')}`,
  `DELETE FROM campaigns WHERE id IN ${IDS('campaigns')}`,
  `DELETE FROM suppressions WHERE email_hash IN ${KEYS('suppressions')}`,
  `DELETE FROM consents WHERE contact_id IN ${IDS('contacts')}`,
  `DELETE FROM contacts WHERE id IN ${IDS('contacts')}`,
  `DELETE FROM features WHERE id IN ${KEYS('features')}`,
  `DELETE FROM settings WHERE key IN ${KEYS('settings')}`,
];

/** Worker notes kept per campaign id (see src/send/worker.ts); ids are handed out again later. */
const CAMPAIGN_META = (id: number): string[] => [`wave_done_${id}`, `send_baseline:${id}`, `late_review:${id}`, `send_day:${id}`];

export function removeDemo(rt: Runtime, actor: string): { removed: number } {
  let removed = 0;
  const db = rt.store.db;
  rt.store.tx(() => {
    const campaignIds = (db.prepare(`SELECT id FROM campaigns WHERE id IN ${IDS('campaigns')}`).all() as Array<{ id: number }>).map((r) => r.id);
    for (const sql of STEPS) removed += db.prepare(sql).run().changes;
    // SQLite gives the highest free id again, so the next real email or update would reuse a
    // demo id: its worker notes, audit lines, read marker and push marker must not carry over.
    for (const id of campaignIds) {
      for (const key of CAMPAIGN_META(id)) rt.store.deleteMeta(key);
      db.prepare('DELETE FROM audit_log WHERE campaign_id = ?').run(id);
    }
    const newest = Number((db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM updates').get() as { n: number }).n);
    db.prepare('UPDATE update_reads SET last_read_id = MIN(last_read_id, ?)').run(newest);
    const pushed = rt.store.getMeta('push_last_update_id');
    if (pushed !== null && Number(pushed) > newest) rt.store.setMeta('push_last_update_id', String(newest));
    rt.store.db.prepare('DELETE FROM demo_rows').run();
    rt.store.deleteMeta('demo_mode');
    // The real features file (if any) may be imported again now the demo features are gone.
    rt.store.deleteMeta('features_imported_at');
    rt.store.audit(actor, 'demo.remove', null, { removed });
  });
  return { removed };
}
