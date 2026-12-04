import type { Config } from './config.js';
import type { Store } from './db/store.js';
import type { RenderLinks } from './email/render.js';
import type { Campaign } from './types.js';
import { normalizeEmail, signToken, verifyToken, emailHash } from './util/crypto.js';
import { log } from './util/log.js';
import { urlAllowed, withUtm } from './util/urls.js';

/** Unsubscribe address used in previews and test sends. It never removes anyone from anything. */
export const PREVIEW_UNSUBSCRIBE_PATH = '/u/preview';

type CampaignLink = Pick<Campaign, 'id' | 'featureId' | 'segment' | 'linkUrl'>;

export type UnsubscribeResult = { ok: false } | { ok: true; maskedEmail: string; already: boolean };

const HASH_RE = /^[0-9a-f]{64}$/;

/** One-click unsubscribe link. It never expires: people must always be able to leave. */
export function unsubscribeUrl(cfg: Config, recipient: { contactId: number; email: string }): string {
  const token = signToken(cfg.tokenSecret, 'unsubscribe', {
    c: recipient.contactId,
    h: emailHash(recipient.email),
  });
  return `${cfg.web.publicBaseUrl}/u/${token}`;
}

/** Click-counting link for one recipient of one campaign. It never expires. */
export function clickUrl(cfg: Config, campaignId: number, contactId: number): string {
  const token = signToken(cfg.tokenSecret, 'click', { m: campaignId, c: contactId });
  return `${cfg.web.publicBaseUrl}/c/${token}`;
}

/** The campaign's own feature page with our tracking tags. */
export function trackedDestination(cfg: Config, campaign: CampaignLink): string {
  return tagged(campaign.linkUrl, cfg, `${campaign.featureId}-${campaign.id}`, campaign.segment);
}

/**
 * Links for previews, test sends and QA. The unsubscribe link goes to a page that removes nobody,
 * and the content link goes straight to the page (no click is recorded).
 */
export function previewLinks(cfg: Config, campaign: CampaignLink | null, linkUrl: string): RenderLinks {
  const click = campaign
    ? trackedDestination(cfg, { ...campaign, linkUrl })
    : tagged(linkUrl, cfg, 'preview', null);
  return { unsubscribeUrl: `${cfg.web.publicBaseUrl}${PREVIEW_UNSUBSCRIBE_PATH}`, clickUrl: click };
}

/** "priya@example.com" → "p****@example.com", for confirmation pages. */
export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const at = normalized.lastIndexOf('@');
  if (at <= 0) return '****';
  return `${normalized.charAt(0)}****${normalized.slice(at)}`;
}

/**
 * Applies an unsubscribe link. The address goes on the "do not email" list by its hash, the
 * person's consent is withdrawn, and the event and audit entry are written once. Running it
 * again is harmless and reports `already: true`.
 */
export function handleUnsubscribe(
  deps: { store: Store; cfg: Config },
  token: string,
  via: 'one_click' | 'page',
): UnsubscribeResult {
  const payload = verifyToken(deps.cfg.tokenSecret, 'unsubscribe', token);
  const contactId = payload?.c;
  const hash = payload?.h;
  if (!isId(contactId) || typeof hash !== 'string' || !HASH_RE.test(hash)) return { ok: false };
  const { store } = deps;

  return store.tx(() => {
    const found = store.getContact(contactId);
    const contact = found && found.emailHash === hash ? found : null;
    // Record how they withdrew before the list entry does it with a generic method.
    if (contact) store.withdrawConsent(contact.id, `unsubscribe_${via}`);
    const added = store.suppress({ hash }, 'unsubscribed', null, via);
    if (added) {
      const lastSend = contact ? store.findLatestSentRecipientByEmail(contact.email) : null;
      const campaignId = lastSend?.campaignId ?? null;
      store.addEvent({ campaignId, contactId, emailHash: hash, type: 'unsubscribe', detail: via });
      store.audit('recipient', 'contact.unsubscribe', campaignId, { contactId });
      log.info('unsubscribed', { contactId, campaignId, via });
    }
    return { ok: true, maskedEmail: contact ? maskEmail(contact.email) : 'your address', already: !added };
  });
}

/**
 * Records a click and returns where to send the reader: always the campaign's own feature page,
 * never an address taken from the request.
 */
export function handleClick(deps: { store: Store; cfg: Config }, token: string): { location: string } | null {
  const payload = verifyToken(deps.cfg.tokenSecret, 'click', token);
  const campaignId = payload?.m;
  const contactId = payload?.c;
  if (!isId(campaignId) || !isId(contactId)) return null;
  const campaign = deps.store.getCampaign(campaignId);
  if (!campaign) return null;
  const { cfg } = deps;
  if (!urlAllowed(campaign.linkUrl, cfg.site.allowedHosts, { requireHttps: !cfg.site.allowPrivateFetch })) {
    log.warn('click refused: the campaign link is not on an allowed host', { campaignId });
    return null;
  }
  deps.store.addEvent({ campaignId, contactId, type: 'click' });
  return { location: trackedDestination(cfg, campaign) };
}

function tagged(linkUrl: string, cfg: Config, campaign: string, content: string | null): string {
  try {
    return withUtm(linkUrl, {
      source: cfg.utm.source,
      medium: cfg.utm.medium,
      campaign,
      ...(content ? { content } : {}),
    });
  } catch {
    // Not a valid URL. Keep it as it is so the QA checks can report it.
    return linkUrl;
  }
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
