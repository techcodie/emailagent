/**
 * Sends Web Push for new updates. owner: home-emails (a stub until then). The server also runs it
 * every 15 seconds through `dispatchPushNow`.
 */
import type { Runtime } from '../runtime.js';
import type { JobDef } from './index.js';

export async function dispatchPushNow(_rt: Runtime): Promise<void> {}

export const pushDispatchJob: JobDef = {
  name: 'push-dispatch',
  pattern: '* * * * *',
  runsInDemo: true,
  run: (rt) => dispatchPushNow(rt),
};
