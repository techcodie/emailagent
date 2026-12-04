/**
 * The inbox (inbox.ts rows of ApiEndpoints, plus the message HTML for the sandboxed frame).
 * Reading needs a viewer; answering, marking done and Do not email need an approver.
 */
import { z } from 'zod';
import type { ApiErrorCode, ThreadDetail } from '../../api/contract.js';
import type { AuthUser } from '../../auth/types.js';
import {
  InboxError,
  checkMailboxNow,
  getThread,
  listThreads,
  mailboxStatus,
  saveReplyDraft,
  sendReply,
  setThreadDone,
  suggestReply,
  testMailbox,
  threadDoNotEmail,
  withSignOff,
} from '../../inbox/service.js';
import { getMessageRow } from '../../inbox/threads.js';
import { ApiHttpError, idParam, parseBody, parseQuery, type ApiPlugin } from './context.js';

const listQuery = z.object({
  filter: z.enum(['needs_reply', 'interested', 'all', 'done']).optional(),
  q: z.string().max(100).optional(),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const textBody = z.object({ text: z.string().max(4000, 'Please keep the answer under 4,000 characters.') });
const doneBody = z.object({ done: z.boolean() });
const doNotEmailBody = z.object({ note: z.string().max(300).optional() });
const server = z.object({
  host: z.string().trim().min(1, 'Please enter the server name.').max(253),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['tls', 'starttls']),
  username: z.string().max(320),
  password: z.string().max(500).optional(),
  folder: z.string().max(200).optional(),
  sameAsSmtp: z.boolean(),
});
const testBody = z.object({ imap: server.optional() });
const htmlQuery = z.object({ images: z.literal('1').optional() });

const STATUS: Record<InboxError['code'], { status: number; code: ApiErrorCode }> = {
  not_found: { status: 404, code: 'not_found' },
  do_not_email: { status: 409, code: 'conflict' },
  empty: { status: 400, code: 'bad_request' },
  rate_limited: { status: 429, code: 'rate_limited' },
  mail_failed: { status: 502, code: 'mail_failed' },
  off: { status: 409, code: 'conflict' },
};

/** Inbox errors carry plain words already; they become the API's error answers. */
async function guarded<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InboxError) {
      const { status, code } = STATUS[err.code];
      throw new ApiHttpError(status, code, err.message);
    }
    throw err;
  }
}

export const inboxPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;
  /** Every thread answer shows the sign-off of the person looking at it. */
  const forUser = async (user: AuthUser | null, fn: () => Promise<ThreadDetail> | ThreadDetail): Promise<ThreadDetail> => {
    const d = await guarded(fn);
    return user ? withSignOff(rt, d, user.name) : d;
  };

  ctx.route('GET /api/inbox', 'viewer', (req) => listThreads(rt, parseQuery(listQuery, req.query)));

  ctx.route('GET /api/inbox/status', 'viewer', () => guarded(() => mailboxStatus(rt)));

  ctx.route('POST /api/inbox/check-now', 'approver', () => guarded(() => checkMailboxNow(rt)), { rateLimitPerMinute: 6 });

  ctx.route('POST /api/inbox/test-connection', 'owner', (req) => guarded(() => testMailbox(rt, parseBody(testBody, req.body).imap)), {
    rateLimitPerMinute: 6,
  });

  ctx.route('GET /api/inbox/threads/:id', 'viewer', (req) =>
    forUser(req.user, () => {
      const thread = getThread(rt, idParam(req.params), { markRead: true });
      if (!thread) throw new InboxError('not_found', 'That conversation does not exist.');
      return thread;
    }),
  );

  ctx.route('PUT /api/inbox/threads/:id/draft', 'approver', (req) =>
    forUser(req.user, () => saveReplyDraft(rt, idParam(req.params), parseBody(textBody, req.body).text, ctx.actor(req.user as AuthUser))),
  );

  ctx.route('POST /api/inbox/threads/:id/suggest', 'approver', (req) => forUser(req.user, () => suggestReply(rt, idParam(req.params), ctx.actor(req.user as AuthUser))), {
    rateLimitPerMinute: 10,
  });

  ctx.route('POST /api/inbox/threads/:id/send', 'approver', (req) =>
    forUser(req.user, () => sendReply(rt, idParam(req.params), parseBody(textBody, req.body).text, { user: req.user as AuthUser, via: 'app' })),
  );

  ctx.route('POST /api/inbox/threads/:id/done', 'approver', (req) =>
    forUser(req.user, () => setThreadDone(rt, idParam(req.params), parseBody(doneBody, req.body).done, ctx.actor(req.user as AuthUser))),
  );

  ctx.route('POST /api/inbox/threads/:id/do-not-email', 'approver', (req) =>
    forUser(req.user, () => threadDoNotEmail(rt, idParam(req.params), parseBody(doNotEmailBody, req.body).note ?? null, ctx.actor(req.user as AuthUser))),
  );

  // The sanitised HTML of one incoming message, for <iframe sandbox="">. Remote images load only
  // with images=1 ("Show images"), so opening a message never tells the sender it was read.
  ctx.raw('GET', '/api/inbox/messages/:id/html', 'viewer', async (request, reply) => {
    const id = idParam((request.params ?? {}) as Record<string, string>);
    const { images } = parseQuery(htmlQuery, request.query);
    const message = getMessageRow(rt.store, id);
    if (!message || !message.htmlSafe) throw new ApiHttpError(404, 'not_found', 'That message has no formatted version.');
    const imgSrc = images === '1' ? "img-src data: https:" : 'img-src data:';
    reply.header('Content-Security-Policy', `sandbox; default-src 'none'; style-src 'unsafe-inline'; ${imgSrc}; frame-ancestors 'self'`);
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    const page = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif;margin:12px;color:#1a1a1a;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${message.htmlSafe}</body></html>`;
    return reply.type('text/html; charset=utf-8').send(page);
  });
};
