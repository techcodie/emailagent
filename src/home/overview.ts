/** Home: this week, numbers, health and the newest updates, in one answer. */
import type { Overview } from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { Runtime } from '../runtime.js';
import { listUpdates } from '../updates/list.js';
import { buildHealth } from './health.js';
import { campaignNumbers, recentNumbers, threadsNeedingReply } from './numbers.js';
import { buildThisWeek } from './this-week.js';

export function buildOverview(rt: Runtime, user: AuthUser): Overview {
  const needsReply = threadsNeedingReply(rt.store);
  const thisWeek = buildThisWeek(rt, user, needsReply);
  return {
    thisWeek,
    numbers: {
      thisEmail: thisWeek.emailId === null ? null : campaignNumbers(rt.store, thisWeek.emailId),
      last30Days: recentNumbers(rt.store, rt.now(), 30),
    },
    health: buildHealth(rt),
    updates: listUpdates(rt.store, user.id, { limit: 8 }).items,
    inboxNeedsReply: needsReply,
    demo: rt.demo,
  };
}
