/**
 * Weekly emails (emails.ts rows of ApiEndpoints, plus the preview for a sandboxed frame).
 *
 * Approving in the app follows the same rule as the emailed approval page: the approver sends back
 * the fingerprint of the content they were shown, and a changed email is refused (409), so nobody
 * approves words they did not read. Nothing here sends to a contact; a test goes only to the
 * signed-in person.
 */
import { z } from 'zod';
import type { EmailDetail, EmailStage, RecipientState } from '../../api/contract.js';
import { ApprovalError, approveCampaign, rejectCampaign, requestApproval } from '../../approval.js';
import type { AuthUser } from '../../auth/types.js';
import { previewLinks, renderEmail, sampleRecipient } from '../../email/render.js';
import { previewPictures, savedPictureUrls } from '../../features/view.js';
import { getEmailDetail, listEmails, listRecipients, renderPreview } from '../../home/emails.js';
import { cancelCampaign, draftCampaign, reviseDraft } from '../../pipeline/run.js';
import type { Runtime } from '../../runtime.js';
import { toTransportError } from '../../send/transport.js';
import { pauseCampaign, resumeCampaign } from '../../send/worker.js';
import type { Campaign } from '../../types.js';
import { log } from '../../util/log.js';
import { ApiHttpError, idParam, parseBody, parseQuery, requireUser, type ApiPlugin } from './context.js';

const STAGES = ['draft', 'blocked', 'waiting_for_ok', 'scheduled', 'sending', 'paused', 'sent', 'rejected', 'expired', 'cancelled', 'failed'] as const satisfies readonly EmailStage[];
const STATES = ['queued', 'sent', 'delivered', 'clicked', 'replied', 'bounced', 'unsubscribed', 'complained', 'failed', 'skipped'] as const satisfies readonly RecipientState[];

const listSchema = z.object({
  stage: z.enum(STAGES).optional(),
  cursor: z.string().max(20).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const recipientsSchema = z.object({
  state: z.enum(STATES).optional(),
  cursor: z.string().max(20).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const note = (what: string) => z.string().trim().min(1, what).max(1000);
const approveSchema = z.object({
  fingerprint: z.string().trim().toLowerCase().regex(/^[0-9a-f]{16}$/, 'The fingerprint is not valid. Reload the page.'),
  note: z.string().trim().max(1000).optional(),
});
const rejectSchema = z.object({ note: note('Please say what should change') });
const pauseSchema = z.object({ reason: note('Please say why') });
const resumeSchema = z.object({ note: note('Please say why it is safe to go on') });
const cancelSchema = z.object({ note: note('Please say why') });
const draftNowSchema = z.object({ featureId: z.string().max(80).optional(), segment: z.string().max(80).optional() });
const editsSchema = z.object({
  subject: z.string().max(200).optional(),
  preheader: z.string().max(300).optional(),
  paragraphs: z.array(z.string().max(2000)).min(1).max(6).optional(),
  linkText: z.string().max(120).optional(),
  imageId: z.string().max(80).nullable().optional(),
  imageAlt: z.string().max(300).optional(),
});
const previewSchema = z.object({ size: z.enum(['desktop', 'phone']).default('desktop') });

/**
 * The sandbox the preview frame runs in: no scripts, no forms, only inline styles and pictures from
 * the app. Pictures saved on a feature come through the app's signed address; other remote
 * pictures stay blocked, so a preview never calls out to another site.
 */
const PREVIEW_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'";

const APPROVAL_MESSAGES: Record<ApprovalError['code'], [number, 'not_found' | 'conflict' | 'gone']> = {
  not_found: [404, 'not_found'],
  not_pending: [409, 'conflict'],
  expired: [410, 'gone'],
  changed: [409, 'conflict'],
  no_recipients: [409, 'conflict'],
  qa_not_passed: [409, 'conflict'],
};

const FRIENDLY: Partial<Record<ApprovalError['code'], string>> = {
  changed: 'This email changed after you opened it. Please read the new version and approve again.',
  not_pending: 'This email is no longer waiting for an OK. Reload to see where it stands.',
  qa_not_passed: 'Only an email that passed the checks can be approved.',
  no_recipients: 'Nobody in this group can be emailed right now, so nothing was approved. Check your contacts first.',
};

function approvalHttpError(err: unknown): never {
  if (err instanceof ApprovalError) {
    const [status, code] = APPROVAL_MESSAGES[err.code];
    throw new ApiHttpError(status, code, FRIENDLY[err.code] ?? err.message);
  }
  throw err;
}

/** v1 functions throw plain errors with plain words for a status that does not allow the action. */
function conflict(err: unknown): never {
  if (err instanceof ApiHttpError) throw err;
  const message = err instanceof Error ? err.message : 'That could not be done.';
  throw new ApiHttpError(409, 'conflict', message.replace(/^Campaign \d+ is /, 'This email is '));
}

export const emailsPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;
  const deps = () => ({ store: rt.store, cfg: rt.cfg, transport: rt.transport, llm: rt.llm, now: () => rt.now() });

  const campaignOr404 = (params: Record<string, string>): Campaign => {
    const campaign = rt.store.getCampaign(idParam(params));
    if (!campaign) throw new ApiHttpError(404, 'not_found', 'That email does not exist.');
    return campaign;
  };
  const detail = (id: number, user: AuthUser): EmailDetail => {
    const d = getEmailDetail(rt, id, user);
    if (!d) throw new ApiHttpError(404, 'not_found', 'That email does not exist.');
    return d;
  };

  ctx.route('GET /api/emails', 'viewer', (req) => listEmails(rt, parseQuery(listSchema, req.query)));

  ctx.route('GET /api/emails/:id', 'viewer', (req) => detail(idParam(req.params), requireUser(req)));

  ctx.route('GET /api/emails/:id/recipients', 'viewer', (req) => {
    const campaign = campaignOr404(req.params);
    return listRecipients(rt, campaign.id, parseQuery(recipientsSchema, req.query));
  });

  ctx.route(
    'POST /api/emails/draft-now',
    'approver',
    async (req) => {
      const user = requireUser(req);
      const body = parseBody(draftNowSchema, req.body);
      const result = await draftCampaign(deps(), {
        kind: 'manual',
        actor: ctx.actor(user),
        requestApproval: true,
        ...(body.featureId ? { featureId: body.featureId } : {}),
        ...(body.segment ? { segment: body.segment } : {}),
      });
      return { outcome: result.outcome, message: result.message, emailId: result.campaign?.id ?? null };
    },
    { rateLimitPerMinute: 4 },
  );

  ctx.route('PATCH /api/emails/:id', 'approver', async (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const edits = parseBody(editsSchema, req.body);
    try {
      await reviseDraft(deps(), campaign.id, edits, ctx.actor(user));
    } catch (err) {
      conflict(err);
    }
    return detail(campaign.id, user);
  });

  ctx.route('POST /api/emails/:id/approve', 'approver', (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const body = parseBody(approveSchema, req.body);
    try {
      approveCampaign({ store: rt.store, cfg: rt.cfg, now: rt.now() }, campaign.id, ctx.actor(user), {
        expectedHash: body.fingerprint,
        ...(body.note ? { note: body.note } : {}),
      });
    } catch (err) {
      approvalHttpError(err);
    }
    return detail(campaign.id, user);
  });

  ctx.route('POST /api/emails/:id/reject', 'approver', (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const body = parseBody(rejectSchema, req.body);
    try {
      rejectCampaign({ store: rt.store, cfg: rt.cfg, now: rt.now() }, campaign.id, ctx.actor(user), body.note);
    } catch (err) {
      approvalHttpError(err);
    }
    return detail(campaign.id, user);
  });

  ctx.route('POST /api/emails/:id/request-approval', 'approver', async (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    try {
      const result = await requestApproval({ store: rt.store, cfg: rt.cfg, transport: rt.transport, now: rt.now() }, campaign.id, ctx.actor(user));
      return { sentTo: result.sentTo.length, expiresAt: result.expiresAt };
    } catch (err) {
      return approvalHttpError(err);
    }
  });

  ctx.route(
    'POST /api/emails/:id/test-send',
    'approver',
    async (req) => {
      const user = requireUser(req);
      const campaign = campaignOr404(req.params);
      const rendered = renderEmail(
        { ...campaign, campaignId: campaign.id },
        rt.cfg,
        { ...sampleRecipient(), email: user.email, firstName: user.name.split(/\s+/)[0] ?? null },
        previewLinks(rt.cfg, campaign, campaign.linkUrl),
      );
      try {
        // Only ever to the person who pressed the button: a test never reaches a contact.
        await rt.transport.send({
          from: rt.cfg.mail.from,
          to: user.email,
          replyTo: rt.cfg.mail.replyTo,
          subject: `[Test] ${rendered.subject}`,
          html: rendered.html,
          text: rendered.text,
          headers: rendered.headers,
        });
      } catch (err) {
        const e = toTransportError(err);
        log.warn('test email not sent', { campaignId: campaign.id, responseCode: e.responseCode });
        return { ok: false, message: 'The test email could not be sent.', hint: 'Check the email account in Settings, then try again.' };
      }
      rt.store.audit(ctx.actor(user), 'campaign.test_send', campaign.id, { count: 1, to: 'self' });
      const file = rt.cfg.mail.transport === 'file';
      return {
        ok: true,
        message: file ? 'Test saved as a file on the server. Nothing is really sent while email is in file mode.' : `Test sent to ${user.email}. It is marked [Test].`,
        hint: null,
      };
    },
    { rateLimitPerMinute: 6 },
  );

  ctx.route('POST /api/emails/:id/pause', 'approver', async (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const { reason } = parseBody(pauseSchema, req.body);
    const moved = await pauseCampaign({ store: rt.store, cfg: rt.cfg, transport: rt.transport }, campaign.id, reason, ctx.actor(user));
    if (!moved) throw new ApiHttpError(409, 'conflict', 'Only an email that is scheduled or sending can be paused.');
    return detail(campaign.id, user);
  });

  ctx.route('POST /api/emails/:id/resume', 'approver', (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const body = parseBody(resumeSchema, req.body);
    let moved = false;
    try {
      moved = resumeCampaign({ store: rt.store, cfg: rt.cfg }, campaign.id, body.note, ctx.actor(user));
    } catch (err) {
      conflict(err);
    }
    if (!moved) throw new ApiHttpError(409, 'conflict', 'Only a paused email can be resumed.');
    return detail(campaign.id, user);
  });

  ctx.route('POST /api/emails/:id/cancel', 'approver', (req) => {
    const user = requireUser(req);
    const campaign = campaignOr404(req.params);
    const body = parseBody(cancelSchema, req.body);
    try {
      cancelCampaign({ store: rt.store }, campaign.id, ctx.actor(user), body.note);
    } catch (err) {
      conflict(err);
    }
    return detail(campaign.id, user);
  });

  ctx.raw('GET', '/api/emails/:id/preview', 'viewer', async (request, reply) => {
    const campaign = campaignOr404((request.params ?? {}) as Record<string, string>);
    parseQuery(previewSchema, request.query);
    // Only this copy for the app's frame changes; what is sent keeps the website's addresses.
    const html = previewPictures(renderPreview(rt, campaign).html, rt.cfg.tokenSecret, savedPictureUrls(rt.store));
    return reply
      .header('Content-Security-Policy', PREVIEW_POLICY)
      .header('X-Frame-Options', 'SAMEORIGIN')
      .header('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(html);
  });
};
