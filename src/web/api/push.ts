/**
 * Web Push subscriptions (push.ts rows of ApiEndpoints). Each person manages only their own
 * devices. Endpoints must belong to a real browser push service, so the server never posts to an
 * address someone typed in.
 */
import { z } from 'zod';
import { sendTestPush } from '../../push/dispatch.js';
import { allowedEndpoint, deleteSubscription, saveSubscription } from '../../push/repo.js';
import { ensureVapidKeys, pushPossible } from '../../push/vapid.js';
import { ApiHttpError, parseBody, requireUser, type ApiPlugin } from './context.js';

const b64 = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/, 'is not valid');
const subscribeSchema = z.object({
  endpoint: z.string().max(1000),
  keys: z.object({ p256dh: b64.max(200), auth: b64.max(100) }),
});
const unsubscribeSchema = z.object({ endpoint: z.string().max(1000) });

export const pushPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;

  ctx.route('GET /api/push/key', 'viewer', () => {
    if (!pushPossible(rt.cfg.web.publicBaseUrl)) return { publicKey: null, supported: false };
    return { publicKey: ensureVapidKeys(rt).publicKey, supported: true };
  });

  ctx.route(
    'POST /api/push/subscribe',
    'viewer',
    (req) => {
      const user = requireUser(req);
      const body = parseBody(subscribeSchema, req.body);
      if (!allowedEndpoint(body.endpoint)) {
        throw new ApiHttpError(400, 'bad_request', 'This browser’s notification service is not supported.', { endpoint: 'is not a known push service' });
      }
      saveSubscription(rt.store, user.id, { endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth }, rt.now());
      return { ok: true as const };
    },
    { rateLimitPerMinute: 10 },
  );

  ctx.route('POST /api/push/unsubscribe', 'viewer', (req) => {
    const user = requireUser(req);
    const body = parseBody(unsubscribeSchema, req.body);
    deleteSubscription(rt.store, body.endpoint, user.id);
    return { ok: true as const };
  });

  ctx.route('POST /api/push/test', 'viewer', (req) => sendTestPush(rt, requireUser(req).id), { rateLimitPerMinute: 5 });
};
