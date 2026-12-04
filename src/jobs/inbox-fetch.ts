/**
 * Fetches new mail every 2 minutes. Off in demo mode: demo data never reads a real mailbox.
 * Failures are counted and shown (inbox.failing after 3 in a row); the job itself never throws.
 */
import { checkMailboxNow } from '../inbox/service.js';
import type { JobDef } from './index.js';

export const inboxFetchJob: JobDef = {
  name: 'inbox-fetch',
  pattern: '*/2 * * * *',
  runsInDemo: false,
  run: async (rt) => {
    if (!rt.cfg.mail.imap) return;
    await checkMailboxNow(rt);
  },
};
