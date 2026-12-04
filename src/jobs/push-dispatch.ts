/**
 * Sends Web Push for new updates: every minute as a job, and every 15 seconds in the server
 * through `dispatchPushNow`. The two never overlap, so a device never gets the same push twice.
 */
import { dispatchPush } from '../push/dispatch.js';
import type { Runtime } from '../runtime.js';
import { log } from '../util/log.js';
import type { JobDef } from './index.js';

let running: Promise<void> | null = null;

export async function dispatchPushNow(rt: Runtime): Promise<void> {
  if (running) return running;
  running = dispatchPush(rt)
    .then(() => undefined)
    .catch((err: unknown) => log.warn('push dispatch failed', { error: err instanceof Error ? err.message : 'unknown' }))
    .finally(() => {
      running = null;
    });
  return running;
}

export const pushDispatchJob: JobDef = {
  name: 'push-dispatch',
  pattern: '* * * * *',
  runsInDemo: true,
  run: (rt) => dispatchPushNow(rt),
};
