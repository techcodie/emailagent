/** Home: this week, numbers, health and the newest updates. owner: home-emails (a stub until then). */
import type { Overview } from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { Runtime } from '../runtime.js';

export function buildOverview(_rt: Runtime, _user: AuthUser): Overview {
  throw new Error('not ready');
}
