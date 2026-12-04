/**
 * The setup wizard's endpoints (setup.ts rows of ApiEndpoints). The owner step is the only public
 * one: it works once, and from another computer it needs the setup code printed at start-up.
 */
import { z } from 'zod';
import type { SetupStepId } from '../../api/contract.js';
import { hashPassword, passwordProblem } from '../../auth/passwords.js';
import { insertUser, toAuthUser } from '../../auth/users.js';
import { isEmail } from '../../config.js';
import { seedDemo } from '../../demo/index.js';
import { checkSetupCode, deleteSetupCode, hasOwner, isLoopbackAddress } from '../../settings/first-run.js';
import { markStepDone, markStepSkipped, setupState, setupSummary, SKIPPABLE } from '../../setup/state.js';
import {
  claudeSchema,
  claudeValues,
  companySchema,
  companyValues,
  emailSchema,
  emailValues,
  saveSection,
  scheduleSchema,
  scheduleValues,
} from '../../setup/steps.js';
import { buildSessionInfo, signIn } from './auth.js';
import { ApiHttpError, parseBody, requireUser, setSetupSummaryProvider, type ApiPlugin } from './context.js';
import { inviteMember } from './settings.js';

const ownerSchema = z.object({
  name: z.string().trim().min(1, 'Please enter your name').max(80),
  email: z.string().trim().max(254),
  password: z.string().max(200),
  setupCode: z.string().trim().max(20).optional(),
});

const approversSchema = z.object({
  includeMe: z.boolean(),
  others: z.array(z.object({ name: z.string().trim().min(1, 'Please enter a name').max(80), email: z.string().trim().max(254) })).max(10),
});

const skipSchema = z.object({ step: z.enum(['owner', 'company', 'email', 'claude', 'approvers', 'schedule', 'contacts', 'features', 'done']) });

export const setupPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;
  setSetupSummaryProvider((r, request) => setupSummary(r, request.ip));

  ctx.route('GET /api/setup', 'owner', (req) => setupState(rt, req.raw.ip));

  ctx.route(
    'POST /api/setup/owner',
    'public',
    async (req) => {
      const body = parseBody(ownerSchema, req.body);
      if (hasOwner(rt.store)) throw new ApiHttpError(409, 'setup_done', 'The owner account already exists. Please sign in.');
      if (!isLoopbackAddress(req.raw.ip) && !(body.setupCode && checkSetupCode(rt.store, rt.dataDir, rt.inMemory, body.setupCode))) {
        throw new ApiHttpError(403, 'forbidden', 'That setup code is not right. It was printed where the app was started.', { setupCode: 'This code is not right.' });
      }
      if (!isEmail(body.email)) throw new ApiHttpError(400, 'bad_request', 'Please enter your email address.', { email: 'Please enter a valid email address.' });
      const problem = passwordProblem(body.password, body.email);
      if (problem) throw new ApiHttpError(400, 'bad_request', problem, { password: problem });
      const row = insertUser(rt.store, { name: body.name, email: body.email, role: 'owner', receivesApprovals: true, passwordHash: await hashPassword(body.password) }, rt.now());
      const user = toAuthUser(row);
      deleteSetupCode(rt.store, rt.dataDir, rt.inMemory);
      rt.reload();
      rt.store.audit(ctx.actor(user), 'team.change', null, { userId: user.id, change: 'owner_created' });
      signIn(rt, req.raw, user);
      return buildSessionInfo(rt, req.raw);
    },
    { rateLimitPerMinute: 10 },
  );

  const done = (step: SetupStepId, ip: string) => {
    markStepDone(rt, step);
    return setupState(rt, ip);
  };

  ctx.route('POST /api/setup/company', 'owner', (req) => {
    const body = parseBody(companySchema, req.body);
    saveSection(rt, companyValues(rt, body), ctx.actor(requireUser(req)), 'company');
    return done('company', req.raw.ip);
  });

  ctx.route('POST /api/setup/email', 'owner', async (req) => {
    const body = parseBody(emailSchema, req.body);
    saveSection(rt, await emailValues(rt, body), ctx.actor(requireUser(req)), 'email account');
    return done('email', req.raw.ip);
  });

  ctx.route('POST /api/setup/claude', 'owner', (req) => {
    const body = parseBody(claudeSchema, req.body);
    saveSection(rt, claudeValues(rt, body), ctx.actor(requireUser(req)), 'Claude');
    return done('claude', req.raw.ip);
  });

  ctx.route('POST /api/setup/approvers', 'owner', async (req) => {
    const user = requireUser(req);
    const body = parseBody(approversSchema, req.body);
    const fields: Record<string, string> = {};
    body.others.forEach((o, i) => {
      if (!isEmail(o.email)) fields[`others.${i}.email`] = 'Please enter a valid email address.';
    });
    if (Object.keys(fields).length > 0) throw new ApiHttpError(400, 'bad_request', 'Please check the highlighted fields.', fields);
    rt.store.db.prepare('UPDATE users SET receives_approvals = ?, updated_at = ? WHERE id = ?').run(body.includeMe ? 1 : 0, rt.now().toISOString(), user.id);
    const invites = [];
    for (const other of body.others) invites.push(await inviteMember(rt, ctx.actor(user), { name: other.name, email: other.email, role: 'approver', receivesApprovals: true }));
    rt.reload();
    rt.store.audit(ctx.actor(user), 'team.change', null, { change: 'approvers', invited: invites.length });
    return { state: done('approvers', req.raw.ip), invites };
  });

  ctx.route('POST /api/setup/schedule', 'owner', (req) => {
    const body = parseBody(scheduleSchema, req.body);
    saveSection(rt, scheduleValues(body), ctx.actor(requireUser(req)), 'schedule');
    return done('schedule', req.raw.ip);
  });

  ctx.route('POST /api/setup/skip', 'owner', (req) => {
    const { step } = parseBody(skipSchema, req.body);
    if (!SKIPPABLE.has(step)) throw new ApiHttpError(400, 'bad_request', 'This step is needed and cannot be skipped.');
    markStepSkipped(rt, step);
    return setupState(rt, req.raw.ip);
  });

  ctx.route('POST /api/setup/finish', 'owner', (req) => {
    const user = requireUser(req);
    if (!rt.store.getMeta('setup_completed_at')) rt.store.setMeta('setup_completed_at', rt.now().toISOString());
    rt.reload();
    rt.store.audit(ctx.actor(user), 'settings.change', null, { section: 'setup finished' });
    return setupState(rt, req.raw.ip);
  });

  ctx.route('POST /api/setup/demo', 'owner', (req) => {
    seedDemo(rt, ctx.actor(requireUser(req)));
    rt.reload();
    return buildSessionInfo(rt, req.raw);
  });
};
