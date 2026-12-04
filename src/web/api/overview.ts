/**
 * Home and the sending switch (overview.ts rows of ApiEndpoints). Stopping all sending is open to
 * approvers, because stopping is always safe; switching it back on needs the owner and a note.
 */
import { z } from 'zod';
import { buildOverview } from '../../home/overview.js';
import { sendingState } from '../../home/health.js';
import { ApiHttpError, parseBody, requireUser, type ApiPlugin } from './context.js';

const stopSchema = z.object({ reason: z.string().trim().min(1, 'Please say why').max(500) });
const resumeSchema = z.object({ note: z.string().trim().min(1, 'Please write a short note').max(1000) });

export const overviewPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;

  ctx.route('GET /api/overview', 'viewer', (req) => buildOverview(rt, requireUser(req)));

  ctx.route('POST /api/sending/stop', 'approver', (req) => {
    const user = requireUser(req);
    const { reason } = parseBody(stopSchema, req.body);
    // Stopping twice keeps the first reason and time: the first stop is what people need to see.
    if (!rt.store.sendingStopped().stopped) rt.store.stopAllSending(reason, ctx.actor(user));
    return sendingState(rt.store);
  });

  ctx.route('POST /api/sending/resume', 'owner', (req) => {
    const user = requireUser(req);
    const { note } = parseBody(resumeSchema, req.body);
    if (!rt.store.sendingStopped().stopped) throw new ApiHttpError(409, 'conflict', 'Sending is already switched on.');
    rt.store.resumeAllSending(note, ctx.actor(user));
    return sendingState(rt.store);
  });
};
