/** Sends the optional daily summary email when it is due. owner: home-emails (a stub until then). */
import type { JobDef } from './index.js';

export const dailySummaryJob: JobDef = {
  name: 'daily-summary',
  pattern: '*/15 * * * *',
  runsInDemo: false,
  run: async () => {},
};
