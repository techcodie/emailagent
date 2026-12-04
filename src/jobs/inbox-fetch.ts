/**
 * Fetches new mail every 2 minutes. owner: inbox (a stub that does nothing until the inbox is built).
 * Off in demo mode: demo data never reads a real mailbox.
 */
import type { JobDef } from './index.js';

export const inboxFetchJob: JobDef = {
  name: 'inbox-fetch',
  pattern: '*/2 * * * *',
  runsInDemo: false,
  run: async () => {},
};
