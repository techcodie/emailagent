/**
 * The web door: approval pages, unsubscribe and click links, the SES webhook and the admin page.
 *
 * - GET never changes anything (email security scanners open links); only the POST forms act.
 * - Every response carries a strict Content-Security-Policy and other security headers.
 * - Bodies are read as raw bytes (64 KB cap) whatever their content type, so one-click unsubscribe
 *   (RFC 8058) and SNS (JSON sent as text/plain) both work; each route reads what it needs.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ApprovalError, approveCampaign, fingerprintOf, rejectCampaign, verifyApprovalToken } from '../approval.js';
import { describeConfig, type Config } from '../config.js';
import { getFeatureRecord } from '../db/features-repo.js';
import type { Store } from '../db/store.js';
import { previewLinks, renderEmail, sampleRecipient } from '../email/render.js';
import { parseFeatures } from '../features.js';
import { handleClick, handleUnsubscribe, maskEmail, PREVIEW_UNSUBSCRIBE_PATH } from '../links.js';
import type { LlmClient } from '../llm/client.js';
import { cancelCampaign } from '../pipeline/run.js';
import { dailyCapFor, firstDayWave, pauseCampaign, resumeCampaign } from '../send/worker.js';
import type { Campaign, CampaignStatus, Transport } from '../types.js';
import { verifyToken } from '../util/crypto.js';
import { log } from '../util/log.js';
import { formatLocal, nextCronRun } from '../util/time.js';
import { handleSnsMessage } from '../webhooks/ses.js';
import { parseCookies, PRE_COOKIE, readSession, serializeCookie, SESSION_COOKIE, SESSION_DAYS } from '../auth/sessions.js';
import { csrfToken, csrfMatches } from '../auth/csrf.js';
import { createRuntime, type Runtime } from '../runtime.js';
import { createApiContext, errorBody, MinuteLimiter, sendApiError, setRequestState } from './api/context.js';
import { API_PLUGINS } from './api/index.js';
import * as pages from './pages.js';
import { isAppRequest, registerSpa, serveAppPage } from './spa.js';

export interface ServerDeps {
  store: Store;
  cfg: Config;
  transport: Transport;
  llm?: LlmClient | null;
  now?: () => Date;
  /** For tests: how the SES webhook fetches SNS certificates and confirms subscriptions. */
  sns?: { fetchCert?: (url: string) => Promise<string>; confirm?: (subscribeUrl: string) => Promise<void> };
  /** Requests a minute per IP address on the token and admin pages (default 60). */
  rateLimitPerMinute?: number;
  /** Version 2: the runtime behind the app and the API; made from the fields above when absent. */
  runtime?: Runtime;
  /** Where the built app lives (tests point it at a scratch folder). */
  uiDir?: string;
  /** Requests a minute per IP address on /api (default 300). */
  apiRateLimitPerMinute?: number;
}

/** Server deps that read the runtime on every use, so the version 1 pages follow saved settings. */
export function serverDepsFromRuntime(rt: Runtime, extra: Partial<ServerDeps> = {}): ServerDeps {
  return {
    ...extra,
    runtime: rt,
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
  };
}

/** The app's policy: its own scripts, styles and images only. The version 1 pages keep theirs. */
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const BODY_LIMIT = 64 * 1024;
/** SNS messages carry up to 256 KB, and the escaping inside the SNS envelope adds to that. */
const SNS_BODY_LIMIT = 512 * 1024;
/** verifyToken refuses anything longer. */
const TOKEN_MAX = 2048;
const NOTE_MAX = 1000;
const NAME_MAX = 80;
const ID_RE = /^[1-9]\d{0,8}$/;

type TokenParams = { Params: { token: string } };
type IdParams = { Params: { id: string } };
type Query = { Querystring: Record<string, string | undefined> };

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { cfg } = deps;
  const rt = deps.runtime ?? createRuntime({ cfg, store: deps.store, transport: deps.transport, llm: deps.llm ?? null, ...(deps.now ? { now: deps.now } : {}) });
  // Behind nginx or Caddy, the client's address comes from X-Forwarded-For (TRUST_PROXY).
  // Signed tokens are longer than the router's default limit of 100 characters per parameter.
  const app = Fastify({
    logger: false,
    bodyLimit: BODY_LIMIT,
    trustProxy: cfg.app.trustProxy,
    return503OnClosing: true,
    routerOptions: { maxParamLength: TOKEN_MAX },
  });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  const limiter = new RateLimiter(deps.rateLimitPerMinute ?? 60);
  const apiLimiter = new MinuteLimiter(deps.apiRateLimitPerMinute ?? 300);
  const csp = contentSecurityPolicy(cfg);
  const uiDir = deps.uiDir;

  // The API: the per-IP limit, then who is signed in, then JSON-only and the CSRF header on every
  // state-changing request. Runs before the body is read, so a refused request costs little.
  // Decided by the route the router matched, never by the raw URL: the router decodes "/%61pi/..."
  // to an /api route, so a check on the raw text would let it skip the session, JSON and CSRF rules.
  app.addHook('onRequest', async (request, reply) => {
    if (!isApiRoute(request)) return undefined;
    if (!apiLimiter.allow(request.ip)) {
      reply.header('Retry-After', '60');
      return reply.code(429).send(errorBody('rate_limited', 'That was a lot of requests. Please wait a minute and try again.'));
    }
    const cookies = parseCookies(request.headers.cookie);
    const session = cookies[SESSION_COOKIE] ? readSession(rt.store, cookies[SESSION_COOKIE], rt.now()) : null;
    const pre = !session && cookies[PRE_COOKIE] && /^[A-Za-z0-9_-]{20,64}$/.test(cookies[PRE_COOKIE]) ? cookies[PRE_COOKIE] : null;
    // A session used again slides forward 30 days; the cookie is sent again so it slides too.
    const renewed = session?.renewed && cookies[SESSION_COOKIE]
      ? [serializeCookie(SESSION_COOKIE, cookies[SESSION_COOKIE], { maxAgeSeconds: SESSION_DAYS * 86_400, secure: rt.cfg.web.publicBaseUrl.startsWith('https:') })]
      : [];
    setRequestState(request, { user: session?.user ?? null, sessionHash: session?.idHash ?? null, pre, cookies: renewed });
    if (request.method === 'GET' || request.method === 'HEAD') return undefined;
    const type = String(request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') {
      return reply.code(415).send(errorBody('bad_request', 'Please send this as JSON.'));
    }
    const expected = session ? csrfToken(rt.cfg.tokenSecret, 's', session.idHash) : pre ? csrfToken(rt.cfg.tokenSecret, 'p', pre) : null;
    const given = request.headers['x-csrf-token'];
    if (!expected || !csrfMatches(expected, typeof given === 'string' ? given : undefined)) {
      return reply.code(403).send(errorBody('csrf_failed', 'This page is out of date. Please reload it and try again.'));
    }
    return undefined;
  });

  // Decided by the route the router matched, never by the raw URL: "/%61dmin", "/admin#x" and
  // "http://host/admin" all reach the admin routes, and all spend the admin budget.
  app.addHook('onRequest', async (request, reply) => {
    const bucket = rateBucket(request);
    if (bucket !== null && !limiter.allow(`${bucket}:${request.ip}`)) {
      reply.header('Retry-After', '60');
      sendPage(reply, 429, pages.messagePage('Too many requests', ['Please wait a minute and try again.'], 'error'));
      return reply;
    }
    return undefined;
  });

  // On https, browsers are told to use https only, so nobody on the way can keep a later visit
  // (to the setup or sign-in page) on plain http.
  app.addHook('onSend', async (request, reply, payload) => {
    if (rt.cfg.web.publicBaseUrl.startsWith('https:')) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (isAppRequest(request)) {
      // Iframe endpoints set their own sandbox policy and frame rule; hashed assets their cache rule.
      if (!reply.getHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', APP_CSP);
      if (!reply.getHeader('X-Frame-Options')) reply.header('X-Frame-Options', 'DENY');
      if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Referrer-Policy', 'same-origin');
      return payload;
    }
    reply.header('Content-Security-Policy', csp);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    // Tokens are in URLs, so no page sends a Referer. The admin page has no tokens and needs
    // its own origin on form posts (with "no-referrer", browsers send "Origin: null").
    reply.header('Referrer-Policy', isAdminRoute(request) ? 'same-origin' : 'no-referrer');
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setNotFoundHandler((request, reply) => {
    if (isApiPath(request)) return reply.code(404).send(errorBody('not_found', 'There is nothing at this address.'));
    return serveAppPage(request, reply, uiDir) ?? sendPage(reply, 404, pages.notFoundPage());
  });
  app.setErrorHandler((error, request, reply) => {
    if (isApiRoute(request) || isApiPath(request)) return sendApiError(reply, error, request.routeOptions.url ?? 'unknown');
    const code = errorStatus(error);
    if (code >= 500) log.error('request failed', { route: request.routeOptions.url ?? 'unknown', error: error instanceof Error ? error.message : String(error) });
    const text =
      code === 413 ? 'The request is too large.' : code >= 500 ? 'Something went wrong on our side. Please try again later.' : 'The request could not be read.';
    sendPage(reply, code, pages.messagePage('Sorry', [text], 'error'));
  });

  app.get('/health', async () => ({ ok: true }));
  registerApproval(app, deps);
  registerUnsubscribe(app, deps);
  app.get<TokenParams>('/c/:token', async (request, reply) => {
    const target = handleClick(deps, request.params.token);
    if (!target) return sendPage(reply, 404, pages.messagePage('This link does not work', ['The link is not valid.'], 'error'));
    return reply.redirect(target.location, 302);
  });
  app.post('/webhooks/ses', { bodyLimit: SNS_BODY_LIMIT }, async (request, reply) => {
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (body.length === 0) return reply.code(400).type('text/plain; charset=utf-8').send('empty body');
    const result = await handleSnsMessage({ store: deps.store, cfg: deps.cfg, fetchCert: deps.sns?.fetchCert, confirm: deps.sns?.confirm, now: clock(deps) }, body);
    return reply.code(result.status).type('text/plain; charset=utf-8').send(result.message);
  });
  registerAdmin(app, deps);

  // Version 2: the JSON API (one plugin per area) and the app.
  const ctx = createApiContext(app, rt);
  for (const { name, plugin } of API_PLUGINS) {
    const pending = plugin(app, ctx);
    if (pending instanceof Promise) {
      void app.register(async () => {
        await pending;
      }, { name: `api-${name}` });
    }
  }
  registerSpa(app, rt, uiDir);
  return app;
}

/** Builds the app and listens on HOST:PORT. */
export async function startServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = buildServer(deps);
  await app.listen({ host: deps.cfg.web.host, port: deps.cfg.web.port });
  log.info('web server listening', { host: deps.cfg.web.host, port: deps.cfg.web.port });
  return app;
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

function registerApproval(app: FastifyInstance, deps: ServerDeps): void {
  app.get<TokenParams>('/approve/:token', async (request, reply) => {
    const now = clock(deps);
    const { token } = request.params;
    const verified = verifyApprovalToken(deps, token, now);
    if (!verified.ok) return sendPage(reply, ...approvalProblem(deps, verified.reason, token));
    return sendPage(reply, 200, pages.approvalPage(approvalView(deps, verified.campaign, token, now, null)));
  });

  app.post<TokenParams>('/approve/:token', async (request, reply) => {
    const now = clock(deps);
    const { token } = request.params;
    const verified = verifyApprovalToken(deps, token, now);
    if (!verified.ok) return sendPage(reply, ...approvalProblem(deps, verified.reason, token));
    const form = readForm(request.body);
    const note = (form.get('note') ?? '').trim().slice(0, NOTE_MAX);
    const action = form.get('action');
    const { campaign, approver } = verified;
    try {
      if (action === 'approve') {
        const expectedHash = tokenHashPrefix(deps.cfg, token);
        if (!expectedHash) return sendPage(reply, ...approvalProblem(deps, 'invalid', token));
        const result = approveCampaign({ store: deps.store, cfg: deps.cfg, now }, campaign.id, approver, { expectedHash, note });
        const startsAt = formatLocal(new Date(result.sendAt), deps.cfg.schedule.timezone);
        const page = pages.approvedPage({
          campaignId: campaign.id,
          startsAt,
          recipients: result.recipients,
          first: result.wave1,
          rest: result.recipients - result.wave1,
          gapMinutes: deps.cfg.rules.waveGapMinutes,
        });
        return sendPage(reply, 200, page);
      }
      if (action === 'reject') {
        if (!note) {
          const view = approvalView(deps, campaign, token, now, 'Write a short note saying why you are rejecting it.');
          return sendPage(reply, 400, pages.approvalPage(view));
        }
        rejectCampaign({ store: deps.store, cfg: deps.cfg, now }, campaign.id, approver, note);
        return sendPage(reply, 200, pages.rejectedPage(campaign.id));
      }
      return sendPage(reply, 400, pages.approvalPage(approvalView(deps, campaign, token, now, 'Press Approve or Reject.')));
    } catch (err) {
      if (err instanceof ApprovalError) return sendPage(reply, ...approvalError(err));
      throw err;
    }
  });
}

function approvalView(deps: ServerDeps, campaign: Campaign, token: string, now: Date, error: string | null): pages.ApprovalView {
  const { store, cfg } = deps;
  const tz = cfg.schedule.timezone;
  const recipients = store.eligibleRecipients(campaign.segment, { minDaysBetweenEmails: cfg.rules.minDaysBetweenEmails, now }).length;
  const slot = nextCronRun(cfg.schedule.sendSlotsCron, tz, now);
  const dailyCap = slot ? dailyCapFor(store, cfg, slot).cap : cfg.rules.dailySendCap;
  const firstDay = Math.min(recipients, dailyCap);
  const first = firstDayWave(store, cfg, recipients, slot);
  return {
    platformName: cfg.platform.name,
    campaignId: campaign.id,
    feature: `${featureName(store, cfg, campaign.featureId)} (${campaign.featureId})`,
    segment: segmentLabel(cfg, campaign.segment),
    recipients,
    minDaysBetweenEmails: cfg.rules.minDaysBetweenEmails,
    startsAt: slot ? formatLocal(slot, tz) : null,
    waves: {
      first,
      rest: firstDay - first,
      later: recipients - firstDay,
      firstPercent: cfg.rules.waveFirstPercent,
      gapMinutes: cfg.rules.waveGapMinutes,
      dailyCap,
    },
    limits: { hardBounce: percent(cfg.rules.hardBouncePauseRate), complaint: percent(cfg.rules.complaintPauseRate) },
    expiresAt: campaign.expiresAt ? formatLocal(new Date(campaign.expiresAt), tz) : null,
    preview: emailPreview(cfg, campaign),
    qa: campaign.qa,
    writer: campaign.writer,
    facts: campaign.facts,
    claimMap: campaign.claimMap,
    action: `/approve/${encodeURIComponent(token)}`,
    error,
  };
}

function approvalProblem(deps: ServerDeps, reason: 'invalid' | 'not_found' | 'expired' | 'changed' | 'not_pending', token: string): [number, string] {
  switch (reason) {
    case 'changed':
      return [409, pages.messagePage('This email changed', [
        'The email was edited after this approval link was made, so the link no longer works.',
        'Look for a newer approval email, or ask the team to request approval again.',
      ], 'error')];
    case 'expired':
      return [410, pages.messagePage('This approval link expired', [
        'The approval request ran out of time, so nothing will be sent.',
        'Ask the team to request approval again if the email should still go out.',
      ], 'error')];
    case 'not_pending': {
      const campaign = campaignOfToken(deps, token);
      return [409, pages.messagePage('Nothing to approve', [notPendingText(deps.cfg, campaign)])];
    }
    default:
      return [404, pages.messagePage('This link does not work', ['This approval link is not valid.'], 'error')];
  }
}

function notPendingText(cfg: Config, campaign: Campaign | null): string {
  if (!campaign) return 'This email is no longer waiting for approval.';
  const tz = cfg.schedule.timezone;
  if (campaign.approvedAt && ['approved', 'sending', 'paused', 'sent'].includes(campaign.status)) {
    return `Campaign #${campaign.id} was already approved by ${campaign.approvedBy ?? 'someone'} on ${formatLocal(new Date(campaign.approvedAt), tz)}. It is ${campaign.status} now.`;
  }
  return `Campaign #${campaign.id} is ${campaign.status}, not waiting for approval.`;
}

function approvalError(err: ApprovalError): [number, string] {
  const status = err.code === 'not_found' ? 404 : err.code === 'expired' ? 410 : 409;
  const title = err.code === 'changed' ? 'This email changed' : 'Not approved';
  return [status, pages.messagePage(title, [err.message], 'error')];
}

/** The 16-character content hash prefix the approval token carries. */
function tokenHashPrefix(cfg: Config, token: string): string | null {
  const payload = verifyToken(cfg.tokenSecret, 'approve', token, 0);
  return typeof payload?.h === 'string' && payload.h.length >= 16 ? payload.h : null;
}

function campaignOfToken(deps: ServerDeps, token: string): Campaign | null {
  const payload = verifyToken(deps.cfg.tokenSecret, 'approve', token, 0);
  return typeof payload?.m === 'number' ? deps.store.getCampaign(payload.m) : null;
}

// ---------------------------------------------------------------------------
// Unsubscribe
// ---------------------------------------------------------------------------

function registerUnsubscribe(app: FastifyInstance, deps: ServerDeps): void {
  // deps.cfg is read on each request, so saved settings (company name, privacy address) apply at once.
  const anyBody = { onRequest: acceptAnyContentType };
  const preview = async (_request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> =>
    sendPage(reply, 200, pages.unsubscribePreviewPage(deps.cfg.platform.name));
  app.get(PREVIEW_UNSUBSCRIBE_PATH, preview);
  app.post(PREVIEW_UNSUBSCRIBE_PATH, anyBody, preview);

  // GET only shows a button: a link scanner opening it unsubscribes nobody.
  app.get<TokenParams>('/u/:token', async (request, reply) => {
    const { token } = request.params;
    const payload = verifyToken(deps.cfg.tokenSecret, 'unsubscribe', token);
    const hash = payload?.h;
    if (!payload || typeof payload.c !== 'number' || typeof hash !== 'string') {
      return sendPage(reply, 404, pages.unsubscribeInvalidPage({ platformName: deps.cfg.platform.name, privacyEmail: deps.cfg.platform.privacyEmail }));
    }
    const contact = deps.store.getContact(payload.c);
    const maskedEmail = contact && contact.emailHash === hash ? maskEmail(contact.email) : 'your address';
    if (deps.store.isSuppressedHash(hash)) {
      return sendPage(reply, 200, pages.unsubscribedPage({ platformName: deps.cfg.platform.name, maskedEmail, already: true, privacyEmail: deps.cfg.platform.privacyEmail }));
    }
    return sendPage(reply, 200, pages.unsubscribeConfirmPage({ platformName: deps.cfg.platform.name, maskedEmail, action: `/u/${encodeURIComponent(token)}` }));
  });

  // RFC 8058 one-click: mail providers POST "List-Unsubscribe=One-Click"; any body is accepted.
  app.post<TokenParams>('/u/:token', anyBody, async (request, reply) => {
    const body = Buffer.isBuffer(request.body) ? request.body.subarray(0, 512).toString('utf8') : '';
    const via = /List-Unsubscribe=One-Click/i.test(body) ? 'one_click' : 'page';
    const result = handleUnsubscribe(deps, request.params.token, via);
    if (!result.ok) {
      return sendPage(reply, 404, pages.unsubscribeInvalidPage({ platformName: deps.cfg.platform.name, privacyEmail: deps.cfg.platform.privacyEmail }));
    }
    return sendPage(
      reply,
      200,
      pages.unsubscribedPage({ platformName: deps.cfg.platform.name, maskedEmail: result.maskedEmail, already: result.already, privacyEmail: deps.cfg.platform.privacyEmail }),
    );
  });
}

/** One-click posts may carry any content type, even a malformed one: read the body as plain bytes. */
function acceptAnyContentType(request: FastifyRequest, _reply: FastifyReply, done: () => void): void {
  request.raw.headers['content-type'] = 'application/octet-stream';
  done();
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** Basic auth (user "admin", ADMIN_PASSWORD); POSTs must come from our own pages. */
async function adminGuard(cfg: Config, request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const password = cfg.web.adminPassword;
  if (!password || !basicAuthOk(request.headers.authorization, password)) {
    reply.header('WWW-Authenticate', 'Basic realm="emailagent admin", charset="UTF-8"');
    sendPage(reply, 401, pages.messagePage('Sign in required', ['Sign in as "admin" with the admin password.'], 'error'));
    return reply;
  }
  if (request.method === 'POST' && !sameOrigin(cfg, request)) {
    sendPage(reply, 403, pages.messagePage('Refused', ['Admin forms must be sent from the admin page itself.'], 'error'));
    return reply;
  }
  return undefined;
}

/**
 * The admin routes exist only when ADMIN_PASSWORD is set; otherwise every admin path is a plain 404.
 * They live in their own plugin whose onRequest hook is the guard, so it runs for every request the
 * router sends to them, however the path was spelled.
 */
function registerAdmin(app: FastifyInstance, deps: ServerDeps): void {
  if (!deps.cfg.web.adminPassword) return;
  void app.register(async (admin) => {
    admin.addHook('onRequest', async (request, reply) => adminGuard(deps.cfg, request, reply));
    adminRoutes(admin, deps);
  });
}

const ADMIN_ROUTE = /^\/admin(?:\/|$)/;

/** True when the router matched one of the /api routes (however the path was spelled). */
function isApiRoute(request: FastifyRequest): boolean {
  return (request.routeOptions.url ?? '').startsWith('/api/');
}

/** For answers with no matched route (not found, unreadable): the decoded path, so "/%61pi/x" counts too. */
function isApiPath(request: FastifyRequest): boolean {
  const path = request.url.split('?')[0] ?? '';
  try {
    return decodeURIComponent(path).startsWith('/api/');
  } catch {
    return path.startsWith('/api/');
  }
}

function isAdminRoute(request: FastifyRequest): boolean {
  return ADMIN_ROUTE.test(request.routeOptions.url ?? '');
}

/**
 * Which per-address budget a request spends, by the route it matched (null: none). One-click
 * unsubscribes (POST /u/:token) spend none: mail providers send them from a few shared addresses,
 * and refusing one would keep mailing a person who asked to stop. Their tokens are signed, so
 * guessing them is no use anyway.
 */
function rateBucket(request: FastifyRequest): string | null {
  const route = request.routeOptions.url;
  if (route === undefined) return null;
  if (ADMIN_ROUTE.test(route)) return 'admin';
  if (route === '/approve/:token') return 'approve';
  if (route === '/c/:token') return 'click';
  if (route === '/u/:token') return request.method === 'POST' ? null : 'unsubscribe';
  return null;
}

function adminRoutes(app: FastifyInstance, deps: ServerDeps): void {
  const { store, cfg } = deps;

  app.get<Query>('/admin', async (request, reply) => sendPage(reply, 200, adminHome(deps, flashText(request.query.done), null)));

  app.get<IdParams & Query>('/admin/campaigns/:id', async (request, reply) => {
    const campaign = campaignParam(store, request.params.id);
    if (!campaign) return sendPage(reply, 404, pages.notFoundPage());
    return sendPage(reply, 200, adminCampaign(deps, campaign, flashText(request.query.done), null));
  });

  app.post('/admin/stop', async (request, reply) => {
    const form = adminForm(request.body, 'reason');
    if ('error' in form) return sendPage(reply, 400, adminHome(deps, null, form.error));
    store.stopAllSending(form.text, form.actor);
    log.warn('all sending stopped from the admin page');
    return reply.redirect('/admin?done=stopped', 303);
  });

  app.post('/admin/resume', async (request, reply) => {
    const form = adminForm(request.body, 'note');
    if ('error' in form) return sendPage(reply, 400, adminHome(deps, null, form.error));
    store.resumeAllSending(form.text, form.actor);
    log.info('sending restarted from the admin page');
    return reply.redirect('/admin?done=resumed', 303);
  });

  app.post<IdParams>('/admin/campaigns/:id/:action', async (request, reply) => {
    const campaign = campaignParam(store, request.params.id);
    const action = (request.params as { action?: string }).action;
    if (!campaign || (action !== 'pause' && action !== 'resume' && action !== 'cancel')) return sendPage(reply, 404, pages.notFoundPage());
    const form = adminForm(request.body, action === 'pause' ? 'reason' : 'note');
    if ('error' in form) return sendPage(reply, 400, adminCampaign(deps, campaign, null, form.error));
    try {
      const changed = await campaignAction(deps, campaign.id, action, form.text, form.actor);
      if (!changed) {
        return sendPage(reply, 409, adminCampaign(deps, store.requireCampaign(campaign.id), null, `Campaign #${campaign.id} is ${store.requireCampaign(campaign.id).status}; it cannot be ${action === 'pause' ? 'paused' : 'resumed'} now.`));
      }
    } catch (err) {
      return sendPage(reply, 409, adminCampaign(deps, store.requireCampaign(campaign.id), null, err instanceof Error ? err.message : String(err)));
    }
    return reply.redirect(`/admin/campaigns/${campaign.id}?done=${action}`, 303);
  });
}

async function campaignAction(deps: ServerDeps, id: number, action: 'pause' | 'resume' | 'cancel', text: string, actor: string): Promise<boolean> {
  const { store, cfg, transport } = deps;
  if (action === 'pause') return pauseCampaign({ store, cfg, transport }, id, text, actor);
  if (action === 'resume') return resumeCampaign({ store, cfg }, id, text, actor);
  cancelCampaign({ store }, id, actor, text);
  return true;
}

function adminHome(deps: ServerDeps, flash: string | null, error: string | null): string {
  const { store, cfg } = deps;
  const tz = cfg.schedule.timezone;
  const stopped = store.sendingStopped();
  return pages.adminHomePage({
    platformName: cfg.platform.name,
    stopped: { ...stopped, at: stopped.at ? formatLocal(new Date(stopped.at), tz) : null },
    campaigns: store.listCampaigns({ limit: 30 }).map((campaign) => ({
      campaign,
      stats: store.campaignStats(campaign.id),
      created: formatLocal(new Date(campaign.createdAt), tz),
    })),
    audience: store.audienceSummary(),
    suppressions: store.suppressionCounts(),
    settings: describeConfig(cfg),
    flash,
    error,
  });
}

const UNFINISHED: readonly CampaignStatus[] = ['draft', 'blocked', 'pending_approval', 'approved', 'sending', 'paused'];

function adminCampaign(deps: ServerDeps, campaign: Campaign, flash: string | null, error: string | null): string {
  const { store, cfg } = deps;
  const tz = cfg.schedule.timezone;
  const when = (iso: string | null): string => (iso ? formatLocal(new Date(iso), tz) : '-');
  return pages.adminCampaignPage({
    campaign,
    stats: store.campaignStats(campaign.id),
    details: [
      ['Feature', `${featureName(store, cfg, campaign.featureId)} (${campaign.featureId})`],
      ['Goes to', segmentLabel(cfg, campaign.segment)],
      ['Written by', campaign.writer],
      ['Created', when(campaign.createdAt)],
      ['Approval expires', when(campaign.expiresAt)],
      ['Approved', campaign.approvedAt ? `${when(campaign.approvedAt)} by ${campaign.approvedBy ?? 'unknown'}` : '-'],
      ['Sending starts', when(campaign.sendAt)],
      ['Wave 2 after', when(campaign.nextWaveAt)],
      ['Finished', when(campaign.sentAt)],
      ['Paused because', campaign.pausedReason ?? '-'],
      ['Decision note', campaign.decisionNote ?? '-'],
      ['Content fingerprint', fingerprintOf(campaign)],
    ],
    preview: emailPreview(cfg, campaign),
    audit: store.auditLog({ campaignId: campaign.id, limit: 50 }),
    actions: {
      pause: campaign.status === 'approved' || campaign.status === 'sending',
      resume: campaign.status === 'paused',
      cancel: UNFINISHED.includes(campaign.status),
    },
    flash,
    error,
  });
}

const FLASH: Record<string, string> = {
  stopped: 'All sending is stopped.',
  resumed: 'Sending is running again.',
  pause: 'The campaign is paused and the team was told.',
  resume: 'The campaign will continue at the next send tick.',
  cancel: 'The campaign is cancelled. Nothing more is sent for it.',
};

function flashText(value: string | undefined): string | null {
  return value === undefined ? null : (FLASH[value] ?? null);
}

/** A person's name and a required note or reason from an admin form. */
function adminForm(body: unknown, field: 'reason' | 'note'): { actor: string; text: string } | { error: string } {
  const form = readForm(body);
  const name = (form.get('name') ?? '').trim().slice(0, NAME_MAX);
  const text = (form.get(field) ?? '').trim().slice(0, NOTE_MAX);
  if (!name) return { error: 'Write your name, so the audit log shows who did this.' };
  if (!text) return { error: field === 'reason' ? 'Write the reason.' : 'Write a note saying what you checked.' };
  return { actor: `admin page (${name})`, text };
}

function campaignParam(store: Store, id: string): Campaign | null {
  return ID_RE.test(id) ? store.getCampaign(Number(id)) : null;
}

function basicAuthOk(header: string | undefined, password: string): boolean {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '');
  if (!match?.[1]) return false;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return false;
  // Both parts are always compared, in constant time, so timing says nothing about either.
  const userOk = sameSecret(decoded.slice(0, colon), 'admin');
  const passwordOk = sameSecret(decoded.slice(colon + 1), password);
  return userOk && passwordOk;
}

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** The Origin header (or, without one, the Referer) must name PUBLIC_BASE_URL's host. */
function sameOrigin(cfg: Config, request: FastifyRequest): boolean {
  const expected = new URL(cfg.web.publicBaseUrl).host;
  const origin = request.headers.origin;
  const source = typeof origin === 'string' && origin !== '' && origin !== 'null' ? origin : request.headers.referer;
  if (typeof source !== 'string' || source === '') return false;
  try {
    return new URL(source).host === expected;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Only inline styles, https (and data:) images, and forms back to this site. The sandboxed email
 * previews are srcdoc frames: they inherit this policy, so their inline styles and https images
 * load and nothing else does. In local testing (ALLOW_PRIVATE_FETCH), http images are allowed too.
 */
function contentSecurityPolicy(cfg: Config): string {
  const images = cfg.site.allowPrivateFetch ? "https: http: data:" : 'https: data:';
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src ${images}`,
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function emailPreview(cfg: Config, campaign: Campaign): pages.EmailPreview {
  const rendered = renderEmail({ ...campaign, campaignId: campaign.id }, cfg, sampleRecipient(), previewLinks(cfg, campaign, campaign.linkUrl));
  return { subject: rendered.subject, preheader: campaign.preheader, html: rendered.html, linkUrl: campaign.linkUrl };
}

/** The feature's name from the database, else the features file, else its id. */
function featureName(store: Store, cfg: Config, featureId: string): string {
  const saved = getFeatureRecord(store, featureId);
  if (saved) return saved.name;
  try {
    const { features } = parseFeatures(readFileSync(cfg.site.featuresFile, 'utf8'), cfg);
    return features.find((f) => f.id === featureId)?.name ?? featureId;
  } catch {
    return featureId;
  }
}

function segmentLabel(cfg: Config, id: string): string {
  return cfg.segments.find((s) => s.id === id)?.label ?? id;
}

function percent(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

function readForm(body: unknown): URLSearchParams {
  if (!Buffer.isBuffer(body)) return new URLSearchParams();
  return new URLSearchParams(body.toString('utf8'));
}

/** The HTTP status Fastify attached to an error (413 for a large body), or 500. */
function errorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 500;
  const code = error.statusCode;
  return typeof code === 'number' && code >= 400 && code < 600 ? code : 500;
}

function sendPage(reply: FastifyReply, status: number, html: string): FastifyReply {
  return reply.code(status).type('text/html; charset=utf-8').send(html);
}

function clock(deps: ServerDeps): Date {
  return deps.now ? deps.now() : new Date();
}

/** At most `perMinute` requests per address in each one-minute window. Memory only. */
class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(private readonly perMinute: number) {}

  allow(key: string): boolean {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.start >= 60_000) {
      if (this.hits.size >= 10_000) this.prune(now);
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.perMinute;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.hits) if (now - entry.start >= 60_000) this.hits.delete(key);
    if (this.hits.size >= 10_000) this.hits.clear();
  }
}
