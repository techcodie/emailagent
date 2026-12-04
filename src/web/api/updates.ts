/** The timeline and the bell: updates newest first, with each person's own unread marker. */
import { z } from 'zod';
import type { AuthUser } from '../../auth/types.js';
import { listUpdates, markRead } from '../../updates/list.js';
import { parseBody, parseQuery, type ApiPlugin } from './context.js';

const id = z.coerce.number().int().positive();
const querySchema = z.object({
  before: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  unread: z.literal('1').optional(),
  emailId: id.optional(),
  threadId: id.optional(),
  contactId: id.optional(),
});
const readSchema = z.object({ upToId: z.number().int().min(0) });

export const updatesPlugin: ApiPlugin = (_app, ctx) => {
  const { store } = ctx.runtime;

  ctx.route('GET /api/updates', 'viewer', (req) => {
    const user = req.user as AuthUser;
    return listUpdates(store, user.id, parseQuery(querySchema, req.query));
  });

  ctx.route('POST /api/updates/read', 'viewer', (req) => {
    const user = req.user as AuthUser;
    const body = parseBody(readSchema, req.body);
    return { unread: markRead(store, user.id, body.upToId) };
  });
};
