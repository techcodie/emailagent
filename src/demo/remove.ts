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

export function removeDemo(rt: Runtime, actor: string): { removed: number } {
  let removed = 0;
  rt.store.tx(() => {
    for (const sql of STEPS) removed += rt.store.db.prepare(sql).run().changes;
    rt.store.db.prepare('DELETE FROM demo_rows').run();
    rt.store.deleteMeta('demo_mode');
    // The real features file (if any) may be imported again now the demo features are gone.
    rt.store.deleteMeta('features_imported_at');
    rt.store.audit(actor, 'demo.remove', null, { removed });
  });
  return { removed };
}
