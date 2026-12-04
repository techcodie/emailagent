import { describe, expect, it } from 'vitest';
import type { JobDef } from '../src/jobs/index.js';
import { createRuntime } from '../src/runtime.js';
import { startRuntimeScheduler } from '../src/scheduler.js';
import { writeSettings } from '../src/settings/store.js';
import { memoryStore } from './helpers/config.js';

describe('the runtime scheduler', () => {
  it('runs the version 1 jobs plus extra jobs, and restarts them when settings change', () => {
    const store = memoryStore();
    const rt = createRuntime({ env: { DATABASE_PATH: ':memory:' }, store });
    const extra: JobDef = { name: 'inbox-fetch', pattern: '*/2 * * * *', runsInDemo: false, run: async () => {} };
    const scheduler = startRuntimeScheduler(rt, [extra]);
    try {
      expect(scheduler.jobs().map((j) => j.name)).toEqual(['draft', 'report', 'send', 'expiry', 'inbox-fetch']);
      expect(scheduler.jobs()[0]?.pattern).toBe('0 10 * * 1');
      writeSettings(store, rt.cfg.tokenSecret, { DRAFT_CRON: '30 9 * * 2' }, null);
      rt.reload();
      expect(scheduler.jobs()[0]?.pattern).toBe('30 9 * * 2');
      expect(rt.setupComplete).toBe(false);
      store.setMeta('setup_completed_at', new Date().toISOString());
      expect(rt.setupComplete).toBe(true);
    } finally {
      scheduler.stop();
    }
    expect(scheduler.jobs().every((j) => j.stopped)).toBe(true);
  });
});
