/**
 * Fetches new mail every 2 minutes. Off in demo mode: demo data never reads a real mailbox.
 * Failures are counted and shown (inbox.failing after 3 in a row); the job itself never throws.
 */
import { authBackoffMinutes } from '../inbox/fetch.js';
import { checkMailboxNow } from '../inbox/service.js';
import type { JobDef } from './index.js';

export const inboxFetchJob: JobDef = {
  name: 'inbox-fetch',
  pattern: '*/2 * * * *',
  runsInDemo: false,
  run: async (rt) => {
    if (!rt.cfg.mail.imap) return;
    // After a refused password, wait before signing in again (Check now still tries at once).
    const wait = authBackoffMinutes(rt.store);
    const last = Date.parse(rt.store.getMeta('imap_last_check_at') ?? '');
    if (wait > 0 && Number.isFinite(last) && rt.now().getTime() - last < wait * 60_000) return;
    await checkMailboxNow(rt);
  },
};
