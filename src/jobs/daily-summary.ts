/** Sends the optional daily summary email when it is due (checked every 15 minutes). */
import { runDailySummary } from '../summary/daily.js';
import type { JobDef } from './index.js';

export const dailySummaryJob: JobDef = {
  name: 'daily-summary',
  pattern: '*/15 * * * *',
  runsInDemo: false,
  run: async (rt) => {
    await runDailySummary(rt);
  },
};
