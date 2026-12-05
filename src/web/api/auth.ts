/**
 * Sign-in, sign-out, the session the app starts from, password change and invite links.
 * Wrong email and wrong password get the same answer, so nobody can find out who has an account.
 */
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SessionInfo, SetupSummary, UserView } from '../../api/contract.js';
import { csrfToken } from '../../auth/csrf.js';
import { LoginLimiter } from '../../auth/login-limit.js';
import { passwordProblem } from '../../auth/passwords.js';
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  PRE_COOKIE,
  SESSION_COOKIE,
  SESSION_DAYS,
  serializeCookie,
  sessionHash,
} from '../../auth/sessions.js';
import type { AuthUser } from '../../auth/types.js';
import { acceptInvite, authenticate, checkPassword, findInvite, getUserRow, issuePasswordReset, recordLogin, RESET_MINUTES, setPassword, toUserView } from '../../auth/users.js';
import type { Runtime } from '../../runtime.js';
import { hasOwner, isLoopbackAddress } from '../../settings/first-run.js';
import { unreadCount } from '../../updates/list.js';
import { log } from '../../util/log.js';
import { ApiHttpError, currentSetupSummaryProvider, parseBody, RateLimitedError, requestState, type ApiPlugin } from './context.js';

const NO_MATCH = 'That email and password do not match.';

export const VERSION = readVersion();

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '2.0.0';
  } catch {
    return '2.0.0';
  }
}

function secureCookies(rt: Runtime): boolean {
  return rt.cfg.web.publicBaseUrl.startsWith('https:');
}

/** Signs a person in on this request: a new session id, its cookie, and a new CSRF token. */
export function signIn(rt: Runtime, request: FastifyRequest, user: AuthUser): void {
  const ua = typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null;
  const raw = createSession(rt.store, user.id, ua, rt.now());
  recordLogin(rt.store, user.id, rt.now());
  const state = requestState(request);
  state.user = user;
  state.sessionHash = sessionHash(raw);
  state.pre = null;
  state.cookies.push(
    serializeCookie(SESSION_COOKIE, raw, { maxAgeSeconds: SESSION_DAYS * 86_400, secure: secureCookies(rt) }),
    serializeCookie(PRE_COOKIE, '', { maxAgeSeconds: 0, secure: secureCookies(rt) }),
  );
}

/** Ends this request's session and starts a fresh pre-session (for the next sign-in's CSRF token). */
export function signOut(rt: Runtime, request: FastifyRequest): void {
  const state = requestState(request);
  if (state.sessionHash) deleteSession(rt.store, state.sessionHash);
  state.user = null;
  state.sessionHash = null;
  state.cookies.push(serializeCookie(SESSION_COOKIE, '', { maxAgeSeconds: 0, secure: secureCookies(rt) }));
  ensurePreSession(rt, request);
}

/** Before sign-in the CSRF token is bound to a random pre-session cookie. */
function ensurePreSession(rt: Runtime, request: FastifyRequest): void {
  const state = requestState(request);
  if (state.user || state.pre) return;
  state.pre = randomBytes(24).toString('base64url');
  state.cookies.push(serializeCookie(PRE_COOKIE, state.pre, { maxAgeSeconds: null, secure: secureCookies(rt) }));
}

export function csrfFor(rt: Runtime, request: FastifyRequest): string {
  const state = requestState(request);
  if (state.sessionHash) return csrfToken(rt.cfg.tokenSecret, 's', state.sessionHash);
  if (state.pre) return csrfToken(rt.cfg.tokenSecret, 'p', state.pre);
  return '';
}

/** Setup state as far as the session needs it; the setup plugin refines `nextStep`. */
export function setupSummaryFor(rt: Runtime, request: FastifyRequest): SetupSummary {
  const provider = currentSetupSummaryProvider();
  if (provider) return provider(rt, request);
  const needsOwner = !hasOwner(rt.store);
  const complete = !needsOwner && rt.setupComplete;
  return {
    needsOwner,
    complete,
    nextStep: needsOwner ? 'owner' : complete ? null : 'company',
    needsSetupCode: needsOwner && !isLoopbackAddress(request.ip),
  };
}

export function brandOf(rt: Runtime): SessionInfo['brand'] {
  const logo = rt.cfg.app.logoFile;
  const version = logo ? createHash('sha256').update(logo).digest('hex').slice(0, 8) : null;
  return { companyName: rt.cfg.platform.name, brandColour: rt.cfg.app.brandColour, logoUrl: version ? `/brand/logo?v=${version}` : null };
}

export function buildSessionInfo(rt: Runtime, request: FastifyRequest): SessionInfo {
  ensurePreSession(rt, request);
  const { user } = requestState(request);
  const row = user ? getUserRow(rt.store, user.id) : null;
  const view: UserView | null = row ? toUserView(row) : null;
  return {
    user: view,
    csrfToken: csrfFor(rt, request),
    setup: setupSummaryFor(rt, request),
    brand: brandOf(rt),
    demo: rt.demo,
    offline: { ai: rt.cfg.llm.provider === 'offline', mail: rt.cfg.mail.transport === 'file' },
    sendingStopped: rt.store.sendingStopped().stopped,
    unreadUpdates: user ? unreadCount(rt.store, user.id) : 0,
    version: VERSION,
  };
}

const loginSchema = z.object({ email: z.string().trim().min(3).max(254), password: z.string().min(1).max(200) });
const passwordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) });
const acceptSchema = z.object({ token: z.string().min(20).max(100), password: z.string().max(200) });
const resetSchema = z.object({ email: z.string().trim().min(3).max(254) });

/** Emails a password reset link through the configured transport (a file in the outbox when nothing is connected). */
async function emailReset(rt: Runtime, to: string, url: string): Promise<void> {
  const company = rt.cfg.platform.name;
  try {
    await rt.transport.send({
      from: rt.cfg.mail.from,
      to,
      replyTo: rt.cfg.mail.replyTo,
      subject: `Reset your password for ${company}'s outreach app`,
      text: `Hello,\n\nSomeone asked to reset the password for this address. Choose a new password here (the link works for one hour, once):\n${url}\n\nIf it was not you, ignore this email: your password stays the same.\n`,
      html: `<p>Hello,</p><p>Someone asked to reset the password for this address.</p><p><a href="${url}">Choose a new password</a> (the link works for one hour, once).</p><p>If it was not you, ignore this email: your password stays the same.</p>`,
      headers: {},
    });
  } catch (err) {
    log.warn('reset email failed', { error: err instanceof Error ? err.name : 'unknown' });
  }
}

export const authPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;
  const limiter = new LoginLimiter();
  const resetLimiter = new LoginLimiter();

  ctx.route('GET /api/session', 'public', (req) => buildSessionInfo(rt, req.raw));

  ctx.route('POST /api/auth/login', 'public', async (req) => {
    const body = parseBody(loginSchema, req.body);
    const ip = req.raw.ip;
    // Counted before the slow password check, so parallel tries cannot all slip under the limit.
    const check = limiter.attempt(ip, body.email);
    if (!check.allowed) {
      throw new RateLimitedError(`Too many tries. Please wait ${Math.ceil(check.retryAfterSeconds / 60)} minutes and try again.`, check.retryAfterSeconds);
    }
    const user = await authenticate(rt.store, body.email, body.password);
    if (!user) throw new ApiHttpError(400, 'bad_request', NO_MATCH);
    limiter.succeed(ip, body.email);
    const state = requestState(req.raw);
    if (state.sessionHash) deleteSession(rt.store, state.sessionHash);
    signIn(rt, req.raw, user);
    return buildSessionInfo(rt, req.raw);
  });

  ctx.route('POST /api/auth/logout', 'viewer', (req) => {
    signOut(rt, req.raw);
    return buildSessionInfo(rt, req.raw);
  });

  ctx.route('POST /api/auth/password', 'viewer', async (req) => {
    const user = req.user as AuthUser;
    const body = parseBody(passwordSchema, req.body);
    if (!(await checkPassword(rt.store, user.id, body.currentPassword))) {
      throw new ApiHttpError(400, 'bad_request', 'Your current password is not right.', { currentPassword: 'This is not your current password.' });
    }
    const problem = passwordProblem(body.newPassword, user.email);
    if (problem) throw new ApiHttpError(400, 'bad_request', problem, { newPassword: problem });
    await setPassword(rt.store, user.id, body.newPassword, rt.now());
    // Anyone else signed in as this person (a lost phone, say) is signed out.
    deleteUserSessions(rt.store, user.id, requestState(req.raw).sessionHash);
    rt.store.audit(ctx.actor(user), 'user.password_change', null, { userId: user.id });
    return { ok: true };
  });

  // The same answer whether or not the address has an account, and the email goes out in the
  // background, so neither the answer nor its timing tells anyone who has an account.
  ctx.route('POST /api/auth/reset-request', 'public', (req) => {
    const body = parseBody(resetSchema, req.body);
    const check = resetLimiter.attempt(req.raw.ip, body.email);
    if (!check.allowed) {
      throw new RateLimitedError(`Too many tries. Please wait ${Math.ceil(check.retryAfterSeconds / 60)} minutes and try again.`, check.retryAfterSeconds);
    }
    const issued = issuePasswordReset(rt.store, body.email, rt.now());
    if (issued) {
      const url = `${rt.cfg.web.publicBaseUrl.replace(/\/$/, '')}/welcome/${issued.token}`;
      rt.store.audit('system', 'user.password_change', null, { userId: Number(issued.row.id), change: 'reset_link_sent', minutes: RESET_MINUTES });
      void emailReset(rt, String(issued.row.email), url);
    }
    return { ok: true as const };
  });

  ctx.route('GET /api/auth/invite/:token', 'public', (req) => {
    const row = findInvite(rt.store, req.params.token ?? '', rt.now());
    if (!row) throw new ApiHttpError(410, 'gone', 'This invite link has expired or was already used. Ask the owner for a new one.');
    const view = toUserView(row);
    return { email: view.email, name: view.name, role: view.role, companyName: rt.cfg.platform.name, expiresAt: String(row.invite_expires_at), reset: row.password_hash !== null };
  });

  ctx.route('POST /api/auth/invite/accept', 'public', async (req) => {
    const body = parseBody(acceptSchema, req.body);
    const row = findInvite(rt.store, body.token, rt.now());
    if (!row) throw new ApiHttpError(410, 'gone', 'This invite link has expired or was already used. Ask the owner for a new one.');
    const problem = passwordProblem(body.password, String(row.email));
    if (problem) throw new ApiHttpError(400, 'bad_request', problem, { password: problem });
    const reset = row.password_hash !== null;
    const user = await acceptInvite(rt.store, body.token, body.password, rt.now());
    if (!user) throw new ApiHttpError(410, 'gone', 'This invite link has expired or was already used. Ask the owner for a new one.');
    if (reset) {
      // A new password from a reset link signs out every other session, as a password change does.
      deleteUserSessions(rt.store, user.id);
      rt.store.audit(ctx.actor(user), 'user.password_change', null, { userId: user.id, via: 'reset_link' });
    } else {
      rt.store.audit(ctx.actor(user), 'team.change', null, { userId: user.id, change: 'invite_accepted' });
    }
    signIn(rt, req.raw, user);
    return buildSessionInfo(rt, req.raw);
  });
};
