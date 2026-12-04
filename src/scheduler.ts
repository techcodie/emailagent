/**
 * The timed jobs, read in TIMEZONE: the weekly draft, the Monday report, the send tick every
 * minute and the approval expiry every 15 minutes. A job never overlaps itself, and an error is
 * logged and never stops the process.
 */
import { Cron } from 'croner';
import { expireStaleApprovals } from './approval.js';
import type { Config } from './config.js';
import type { Store } from './db/store.js';
import { EXTRA_JOBS, type JobDef } from './jobs/index.js';
import type { LlmClient } from './llm/client.js';
import { notifyTeam } from './notify.js';
import { draftCampaign } from './pipeline/run.js';
import { sendWeeklyReport } from './report.js';
import type { Runtime } from './runtime.js';
import { runSendTick } from './send/worker.js';
import type { Transport } from './types.js';
import { log } from './util/log.js';

export interface SchedulerDeps {
  store: Store;
  cfg: Config;
  transport: Transport;
  llm: LlmClient | null;
  now?: () => Date;
  /** Version 2: false while setup is unfinished, so drafting, sending and the report wait. */
  ready?: () => boolean;
}

export interface ScheduledJob {
  /** 'draft', 'report', 'send', 'expiry', or an extra job's name (src/jobs/). */
  name: string;
  pattern: string;
  /** The next run, read in TIMEZONE; null once stopped. */
  nextRun: Date | null;
  stopped: boolean;
}

export interface Scheduler {
  jobs(): ScheduledJob[];
  stop(): void;
}

export const SEND_TICK_CRON = '* * * * *';
export const EXPIRY_CRON = '*/15 * * * *';

export function startScheduler(deps: SchedulerDeps, extra: ReadonlyArray<[string, string, () => Promise<void>]> = []): Scheduler {
  const { cfg } = deps;
  const plan: Array<[string, string, () => Promise<void>]> = [
    ['draft', cfg.schedule.draftCron, () => weeklyDraft(deps)],
    ['report', cfg.schedule.reportCron, () => weeklyReport(deps)],
    ['send', SEND_TICK_CRON, () => sendTick(deps)],
    ['expiry', EXPIRY_CRON, () => expiry(deps)],
    ...extra,
  ];
  const jobs = plan.map(([name, pattern, run]) => ({ name, pattern, cron: schedule(name, pattern, cfg, run) }));
  const describe = (): ScheduledJob[] =>
    jobs.map((j) => ({ name: j.name, pattern: j.pattern, nextRun: j.cron.nextRun(), stopped: j.cron.isStopped() }));
  const [draft, report] = describe();
  log.info('scheduler started', {
    timezone: cfg.schedule.timezone,
    nextDraft: draft?.nextRun?.toISOString() ?? null,
    nextReport: report?.nextRun?.toISOString() ?? null,
  });
  return {
    jobs: describe,
    stop: () => {
      for (const job of jobs) job.cron.stop();
      log.info('scheduler stopped');
    },
  };
}

/**
 * The version 2 scheduler: the same jobs, reading the store, config, transport and AI from the
 * runtime (so saved settings apply), plus the extra jobs of src/jobs/. Drafting, sending and the
 * report wait until setup is complete; extra jobs also skip demo mode unless they say otherwise.
 * Every job restarts when settings change, so a new schedule takes effect at once.
 */
export function startRuntimeScheduler(rt: Runtime, extraJobs: readonly JobDef[] = EXTRA_JOBS): Scheduler {
  const deps: SchedulerDeps = {
    get store() {
      return rt.store;
    },
    get cfg() {
      return rt.cfg;
    },
    get transport() {
      return rt.transport;
    },
    get llm() {
      return rt.llm;
    },
    now: () => rt.now(),
    ready: () => rt.setupComplete,
  };
  const extra = extraJobs.map((j): [string, string, () => Promise<void>] => [
    j.name,
    j.pattern,
    async () => {
      if (!isReady(deps, j.name) || (rt.demo && !j.runsInDemo)) return;
      await j.run(rt);
    },
  ]);
  let current = startScheduler(deps, extra);
  const unsubscribe = rt.onChange(() => {
    current.stop();
    current = startScheduler(deps, extra);
  });
  return {
    jobs: () => current.jobs(),
    stop: () => {
      unsubscribe();
      current.stop();
    },
  };
}

/** False (with a log line) while setup is unfinished. Version 1 callers have no `ready` and always run. */
function isReady(deps: SchedulerDeps, job: string): boolean {
  if (!deps.ready || deps.ready()) return true;
  log.info('setup is not finished yet; job skipped', { job });
  return false;
}

/** One croner job: in the configured zone, never overlapping itself, errors logged. */
function schedule(job: string, pattern: string, cfg: Config, run: () => Promise<void>): Cron {
  return new Cron(
    pattern,
    {
      timezone: cfg.schedule.timezone,
      protect: () => log.warn('job still running; this turn is skipped', { job }),
      catch: (err: unknown) => log.error('job failed', { job, error: errorText(err) }),
    },
    () => runSafely(job, run),
  );
}

/** Runs one turn of a job. A failure is logged and never thrown, so it stops neither the process nor the other jobs. */
export async function runSafely(job: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    log.error('job failed', { job, error: errorText(err) });
  }
}

async function weeklyDraft(deps: SchedulerDeps): Promise<void> {
  if (!isReady(deps, 'draft')) return;
  // draftCampaign never throws; it skips while a campaign is open and alerts the team on problems.
  const result = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });
  log.info('weekly draft', { runId: result.runId, outcome: result.outcome, campaignId: result.campaign?.id ?? null });
}

async function weeklyReport(deps: SchedulerDeps): Promise<void> {
  if (!isReady(deps, 'report')) return;
  await sendWeeklyReport({ store: deps.store, cfg: deps.cfg, transport: deps.transport, now: clock(deps) });
  log.info('weekly report sent', { recipients: deps.cfg.people.reportTo.length });
}

async function sendTick(deps: SchedulerDeps): Promise<void> {
  if (!isReady(deps, 'send')) return;
  const report = await runSendTick({ store: deps.store, cfg: deps.cfg, transport: deps.transport, ...(deps.now ? { now: deps.now } : {}) });
  for (const c of report.campaigns) {
    if (c.sent + c.failed + c.skipped > 0 || c.note) {
      log.info('send tick', { campaignId: c.id, sent: c.sent, failed: c.failed, skipped: c.skipped, status: c.status });
    }
  }
}

async function expiry(deps: SchedulerDeps): Promise<void> {
  const expired = expireStaleApprovals({ store: deps.store, cfg: deps.cfg, now: clock(deps) });
  if (expired === 0) return;
  await notifyTeam(
    deps,
    `${expired} draft(s) or approval request(s) expired`,
    [
      `${expired} campaign(s) waited longer than APPROVAL_TTL_HOURS (${deps.cfg.rules.approvalTtlHours} h) without approval, counted from the request or, for a draft, from its last check, so they expired. Nothing was sent.`,
      '',
      'To send one anyway, draft it again ("outreach draft --feature <id>") and ask for approval.',
    ].join('\n'),
  );
}

function clock(deps: SchedulerDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
