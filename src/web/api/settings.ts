/**
 * Settings, team and demo removal (settings.ts rows of ApiEndpoints). Every save goes through
 * `saveSection` (checked as a whole, reloads the running app, audited by section name only).
 * Secrets are never sent back: the answers carry "saved, ends in 4f2a" at most.
 */
import { z } from 'zod';
import type { InviteRequest, InviteResult, TeamView } from '../../api/contract.js';
import type { AuthUser } from '../../auth/types.js';
import { getUserByEmail, getUserRow, issueInvite, insertUser, listUsers, setUserActive, toUserView } from '../../auth/users.js';
import { isEmail } from '../../config.js';
import { removeDemo } from '../../demo/index.js';
import { clearAuthBackoff } from '../../inbox/fetch.js';
import type { Runtime } from '../../runtime.js';
import { settingsView, settingsViewFor } from '../../settings/views.js';
import { MAIL_PRESETS } from '../../setup/mail-presets.js';
import { setupSummary } from '../../setup/state.js';
import {
  checkClaude,
  claudeSchema,
  claudeValues,
  companySchema,
  companyValues,
  emailSchema,
  emailValues,
  limitsSchema,
  limitsValues,
  notificationsSchema,
  notificationValues,
  removeLogo,
  saveLogo,
  saveSection,
  scheduleSchema,
  scheduleValues,
  sendTestEmail,
} from '../../setup/steps.js';
import { log } from '../../util/log.js';
import { ApiHttpError, idParam, parseBody, requireUser, type ApiPlugin } from './context.js';

const roleSchema = z.enum(['owner', 'approver', 'viewer']);
const inviteSchema = z.object({
  name: z.string().trim().min(1, 'Please enter a name').max(80),
  email: z.string().trim().max(254),
  role: roleSchema,
  receivesApprovals: z.boolean(),
});
const patchSchema = z.object({ name: z.string().trim().min(1).max(80).optional(), role: roleSchema.optional(), receivesApprovals: z.boolean().optional(), active: z.boolean().optional() });
const testSendSchema = z.object({ to: z.string().trim().max(254).optional() });
const logoSchema = z.object({ dataUrl: z.string().max(800_000) });

function team(rt: Runtime): TeamView {
  return { users: listUsers(rt.store) };
}

/** Emails the invite link when a real email account is connected; the owner always sees the link once. */
async function emailInvite(rt: Runtime, to: string, name: string, url: string): Promise<boolean> {
  if (rt.cfg.mail.transport !== 'smtp' || rt.demo) return false;
  const company = rt.cfg.platform.name;
  try {
    await rt.transport.send({
      from: rt.cfg.mail.from,
      to,
      replyTo: rt.cfg.mail.replyTo,
      subject: `You're invited to ${company}'s outreach app`,
      text: `Hello ${name},\n\nYou have been invited to help with ${company}'s weekly emails.\n\nSet your password here (the link works for 7 days):\n${url}\n`,
      html: `<p>Hello,</p><p>You have been invited to help with the weekly emails.</p><p><a href="${url}">Set your password</a> (the link works for 7 days).</p>`,
      headers: {},
    });
    return true;
  } catch (err) {
    log.warn('invite email failed', { error: err instanceof Error ? err.name : 'unknown' });
    return false;
  }
}

/** Creates a team member without a password and an invite link valid for 7 days. */
export async function inviteMember(rt: Runtime, actor: string, input: InviteRequest): Promise<InviteResult> {
  if (!isEmail(input.email)) throw new ApiHttpError(400, 'bad_request', 'Please enter a valid email address.', { email: 'Please enter a valid email address.' });
  if (getUserByEmail(rt.store, input.email)) throw new ApiHttpError(409, 'conflict', 'This person is already on the team.', { email: 'Already on the team.' });
  const row = insertUser(rt.store, { name: input.name, email: input.email, role: input.role, receivesApprovals: input.role !== 'viewer' && input.receivesApprovals, passwordHash: null }, rt.now());
  const { token } = issueInvite(rt.store, Number(row.id), rt.now());
  const inviteUrl = `${rt.cfg.web.publicBaseUrl.replace(/\/$/, '')}/welcome/${token}`;
  rt.store.audit(actor, 'team.change', null, { userId: Number(row.id), change: 'invited', role: input.role });
  const emailed = await emailInvite(rt, String(row.email), input.name, inviteUrl);
  return { user: toUserView(getUserRow(rt.store, Number(row.id)) ?? row), inviteUrl, emailed };
}

function activeOwners(rt: Runtime): number {
  return listUsers(rt.store).filter((u) => u.role === 'owner' && u.active).length;
}

export const settingsPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;
  const view = () => settingsView(rt);
  const actorOf = (req: { user: AuthUser | null }) => ctx.actor(requireUser(req));

  ctx.route('GET /api/settings', 'viewer', (req) => settingsViewFor(rt, requireUser(req).role));
  ctx.route('GET /api/settings/mail-presets', 'viewer', () => [...MAIL_PRESETS]);

  ctx.route('PUT /api/settings/company', 'owner', (req) => {
    saveSection(rt, companyValues(rt, parseBody(companySchema, req.body)), actorOf(req), 'company');
    return view();
  });
  ctx.route(
    'POST /api/settings/logo',
    'owner',
    (req) => {
      saveLogo(rt, parseBody(logoSchema, req.body).dataUrl, actorOf(req));
      return view();
    },
    { bodyLimit: 1024 * 1024 },
  );
  ctx.route('DELETE /api/settings/logo', 'owner', (req) => {
    removeLogo(rt, actorOf(req));
    return view();
  });

  ctx.route('PUT /api/settings/email', 'owner', async (req) => {
    saveSection(rt, await emailValues(rt, parseBody(emailSchema, req.body)), actorOf(req), 'email account');
    clearAuthBackoff(rt.store);
    return view();
  });
  ctx.route(
    'POST /api/settings/email/test-send',
    'approver',
    async (req) => {
      const user = requireUser(req);
      const to = (parseBody(testSendSchema, req.body).to ?? user.email).toLowerCase();
      // A test only ever goes to the team, never to a contact.
      const member = listUsers(rt.store).some((u) => u.active && u.email.toLowerCase() === to);
      if (!member) throw new ApiHttpError(400, 'bad_request', 'A test can only go to a team member’s address.', { to: 'Use a team member’s address.' });
      return sendTestEmail(rt, to);
    },
    { rateLimitPerMinute: 6 },
  );

  ctx.route('PUT /api/settings/claude', 'owner', async (req) => {
    const body = parseBody(claudeSchema, req.body);
    saveSection(rt, claudeValues(rt, body), actorOf(req), 'Claude');
    // A newly pasted key is checked at once, so the status line is right straight away.
    if (body.mode === 'claude' && body.apiKey) await checkClaude(rt);
    return view();
  });
  ctx.route('POST /api/settings/claude/test', 'owner', () => checkClaude(rt), { rateLimitPerMinute: 6 });

  ctx.route('PUT /api/settings/schedule', 'owner', (req) => {
    saveSection(rt, scheduleValues(parseBody(scheduleSchema, req.body)), actorOf(req), 'schedule');
    return view();
  });
  ctx.route('PUT /api/settings/limits', 'owner', (req) => {
    saveSection(rt, limitsValues(parseBody(limitsSchema, req.body)), actorOf(req), 'limits');
    return view();
  });
  ctx.route('PUT /api/settings/notifications', 'owner', (req) => {
    saveSection(rt, notificationValues(parseBody(notificationsSchema, req.body)), actorOf(req), 'notifications');
    return view();
  });

  ctx.route('GET /api/team', 'viewer', () => team(rt));
  ctx.route('POST /api/team', 'owner', async (req) => {
    const result = await inviteMember(rt, actorOf(req), parseBody(inviteSchema, req.body));
    rt.reload();
    return result;
  });

  ctx.route('PATCH /api/team/:id', 'owner', (req) => {
    const me = requireUser(req);
    const id = idParam(req.params);
    const patch = parseBody(patchSchema, req.body);
    const row = getUserRow(rt.store, id);
    if (!row) throw new ApiHttpError(404, 'not_found', 'That team member does not exist.');
    const current = toUserView(row);
    const losesOwner = current.role === 'owner' && current.active && ((patch.role && patch.role !== 'owner') || patch.active === false);
    if (losesOwner && activeOwners(rt) <= 1) throw new ApiHttpError(409, 'conflict', 'The app needs at least one owner. Make someone else an owner first.');
    if (id === me.id && patch.active === false) throw new ApiHttpError(409, 'conflict', 'You cannot switch yourself off.');
    const role = patch.role ?? current.role;
    rt.store.db
      .prepare('UPDATE users SET name = ?, role = ?, receives_approvals = ?, updated_at = ? WHERE id = ?')
      .run(patch.name ?? current.name, role, role !== 'viewer' && (patch.receivesApprovals ?? current.receivesApprovals) ? 1 : 0, rt.now().toISOString(), id);
    if (patch.active !== undefined && patch.active !== current.active) setUserActive(rt.store, id, patch.active, rt.now());
    rt.store.audit(ctx.actor(me), 'team.change', null, { userId: id, change: 'edited' });
    rt.reload();
    return team(rt);
  });

  ctx.route('POST /api/team/:id/invite', 'owner', async (req) => {
    const id = idParam(req.params);
    const row = getUserRow(rt.store, id);
    if (!row || Number(row.active) !== 1) throw new ApiHttpError(404, 'not_found', 'That team member does not exist.');
    if (typeof row.password_hash === 'string') throw new ApiHttpError(409, 'conflict', 'This person has already set their password.');
    const { token } = issueInvite(rt.store, id, rt.now());
    const inviteUrl = `${rt.cfg.web.publicBaseUrl.replace(/\/$/, '')}/welcome/${token}`;
    rt.store.audit(actorOf(req), 'team.change', null, { userId: id, change: 'invite_renewed' });
    const emailed = await emailInvite(rt, String(row.email), String(row.name), inviteUrl);
    return { user: toUserView(getUserRow(rt.store, id) ?? row), inviteUrl, emailed };
  });

  ctx.route('DELETE /api/team/:id', 'owner', (req) => {
    const me = requireUser(req);
    const id = idParam(req.params);
    const row = getUserRow(rt.store, id);
    if (!row) throw new ApiHttpError(404, 'not_found', 'That team member does not exist.');
    if (id === me.id) throw new ApiHttpError(409, 'conflict', 'You cannot switch yourself off.');
    if (row.role === 'owner' && activeOwners(rt) <= 1) throw new ApiHttpError(409, 'conflict', 'The app needs at least one owner.');
    setUserActive(rt.store, id, false, rt.now());
    rt.store.audit(ctx.actor(me), 'team.change', null, { userId: id, change: 'switched_off' });
    rt.reload();
    return team(rt);
  });

  ctx.route('POST /api/demo/remove', 'owner', (req) => {
    const { removed } = removeDemo(rt, actorOf(req));
    rt.reload();
    return { removed, setup: setupSummary(rt, req.raw.ip) };
  });
};
