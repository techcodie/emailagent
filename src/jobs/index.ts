/**
 * Extra scheduled jobs, next to the version 1 jobs in scheduler.ts. The scheduler runs each in the
 * company's time zone, skips them while setup is unfinished, and skips them in demo mode unless
 * `runsInDemo`. Jobs restart when settings change, so schedule edits take effect at once.
 */
import type { Runtime } from '../runtime.js';
import { dailySummaryJob } from './daily-summary.js';
import { inboxFetchJob } from './inbox-fetch.js';
import { pushDispatchJob } from './push-dispatch.js';

export interface JobDef {
  name: string;
  /** Cron pattern. */
  pattern: string;
  runsInDemo: boolean;
  run(rt: Runtime): Promise<void>;
}

export const EXTRA_JOBS: readonly JobDef[] = [inboxFetchJob, dailySummaryJob, pushDispatchJob];
