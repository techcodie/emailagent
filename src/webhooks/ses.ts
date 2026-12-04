import { X509Certificate, verify as verifySignature } from 'node:crypto';
import { get as httpsGet } from 'node:https';
import { addressOf, type Config } from '../config.js';
import type { Store } from '../db/store.js';
import type { EmailEventType, Recipient } from '../types.js';
import { normalizeEmail } from '../util/crypto.js';
import { log } from '../util/log.js';
import { snsHostOf } from '../util/urls.js';

type Json = Record<string, unknown>;

export interface SnsDeps {
  store: Store;
  cfg: Config;
  /** Downloads the signing certificate (PEM). Defaults to an HTTPS GET, cached in memory. */
  fetchCert?: (url: string) => Promise<string>;
  /** Confirms a subscription by visiting its SubscribeURL. Defaults to an HTTPS GET. */
  confirm?: (subscribeUrl: string) => Promise<void>;
  /** The time now. Defaults to the clock. */
  now?: Date;
}

/** An SNS host in a region: sns.<region>.amazonaws.com, or .amazonaws.com.cn in China. */
const SNS_HOST_RE = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d+\.amazonaws\.com(?:\.cn)?$/;
/** SNS may deliver a notification more than once; the store remembers MessageIds this long. */
const MAX_NOTIFICATION_AGE_MS = 30 * 86_400_000;
const MESSAGE_TYPES = new Set(['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation']);
const NOTIFICATION_KEYS = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'];
const SUBSCRIPTION_KEYS = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
const MAX_BODY_CHARS = 512 * 1024;
const MAX_RECIPIENTS = 50;
const FETCH_TIMEOUT_MS = 5000;
const MAX_CERT_BYTES = 64 * 1024;
const certCache = new Map<string, string>();

/**
 * True for an https address of a .pem file on `host`, or, without a host, on an SNS host of any
 * region. Never an S3 bucket or other Amazon service host.
 */
export function isValidSnsCertUrl(url: string, host?: string): boolean {
  const parsed = snsUrl(url, host);
  return parsed !== null && parsed.pathname.endsWith('.pem');
}

/**
 * Checks an SNS message signature (SignatureVersion 1 = RSA-SHA1, 2 = RSA-SHA256) against the
 * certificate at SigningCertURL, which must be an Amazon SNS address (on `host` when given). Never throws.
 */
export async function verifySnsSignature(
  msg: Record<string, unknown>,
  fetchCert: (url: string) => Promise<string>,
  host?: string,
): Promise<boolean> {
  try {
    const algorithm = msg.SignatureVersion === '1' ? 'sha1' : msg.SignatureVersion === '2' ? 'sha256' : null;
    const certUrl = msg.SigningCertURL;
    const signature = msg.Signature;
    if (!algorithm || typeof certUrl !== 'string' || typeof signature !== 'string' || !signature) return false;
    if (!isValidSnsCertUrl(certUrl, host)) return false;
    const data = stringToSign(msg);
    if (data === null) return false;
    const pem = await fetchCert(certUrl);
    return verifySignature(algorithm, Buffer.from(data, 'utf8'), pem, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/**
 * Handles a POST from Amazon SNS: subscription confirmations, and SES bounce, complaint and
 * delivery notifications. Hard bounces and complaints go on the "do not email" list.
 */
export async function handleSnsMessage(deps: SnsDeps, body: unknown): Promise<{ status: number; message: string }> {
  const topic = deps.cfg.mail.sesSnsTopicArn;
  if (!topic) return { status: 404, message: 'webhook not configured' };
  const msg = parseBody(body);
  if (!msg || typeof msg.Type !== 'string') return { status: 400, message: 'not an SNS message' };
  if (!MESSAGE_TYPES.has(msg.Type)) return { status: 400, message: 'unknown SNS message type' };
  if (msg.TopicArn !== topic) {
    log.warn('SNS message for another topic refused');
    return { status: 403, message: 'wrong topic' };
  }
  const host = snsHostOf(topic);
  if (!host) {
    log.error('SES_SNS_TOPIC_ARN is not an SNS topic ARN');
    return { status: 500, message: 'webhook misconfigured' };
  }
  if (!(await verifySnsSignature(msg, deps.fetchCert ?? fetchSnsCert, host))) {
    log.warn('SNS message with a bad signature refused', { type: msg.Type });
    return { status: 403, message: 'bad signature' };
  }

  if (msg.Type === 'SubscriptionConfirmation') return confirmSubscription(deps, msg, host);
  if (msg.Type === 'UnsubscribeConfirmation') {
    log.warn('SNS topic subscription was removed');
    return { status: 200, message: 'ok' };
  }
  return recordNotification(deps, msg);
}

/**
 * Records a signed notification once. SNS delivers at least once, so a MessageId seen before is
 * answered "duplicate", and a notification older than the 30 days ids are kept for is ignored.
 * Remembering the id and recording the events happen in one transaction.
 */
function recordNotification(deps: SnsDeps, msg: Json): { status: number; message: string } {
  const now = deps.now ?? new Date();
  const messageId = text(msg.MessageId);
  const sentAt = Date.parse(typeof msg.Timestamp === 'string' ? msg.Timestamp : '');
  if (!messageId || Number.isNaN(sentAt)) return { status: 400, message: 'no MessageId or Timestamp' };
  if (now.getTime() - sentAt > MAX_NOTIFICATION_AGE_MS) {
    log.warn('SNS notification older than 30 days ignored');
    return { status: 200, message: 'ignored: older than 30 days' };
  }
  const event = parseJson(msg.Message);
  return deps.store.tx(() => {
    if (!deps.store.rememberSnsMessage(messageId, now)) {
      log.info('SNS notification delivered again, ignored');
      return { status: 200, message: 'duplicate' };
    }
    return { status: 200, message: event ? handleSesEvent(deps.store, event) : 'ignored: not an SES event' };
  });
}

// ---------------------------------------------------------------------------
// SNS details
// ---------------------------------------------------------------------------

function stringToSign(msg: Json): string | null {
  const keys = msg.Type === 'Notification' ? NOTIFICATION_KEYS : msg.Type === 'SubscriptionConfirmation' || msg.Type === 'UnsubscribeConfirmation' ? SUBSCRIPTION_KEYS : null;
  if (!keys) return null;
  let out = '';
  for (const key of keys) {
    const value = msg[key];
    // Subject is signed only when the message has one.
    if (key === 'Subject' && (value === undefined || value === null)) continue;
    if (typeof value !== 'string') return null;
    out += `${key}\n${value}\n`;
  }
  return out;
}

async function confirmSubscription(deps: SnsDeps, msg: Json, host: string): Promise<{ status: number; message: string }> {
  const url = msg.SubscribeURL;
  if (typeof url !== 'string' || !snsUrl(url, host)) return { status: 400, message: 'SubscribeURL is not the SNS address of the topic' };
  try {
    await (deps.confirm ?? visit)(url);
  } catch (err) {
    log.error('SNS subscription not confirmed', { error: err instanceof Error ? err.message : 'unknown' });
    return { status: 502, message: 'could not confirm the subscription' };
  }
  deps.store.audit('ses-webhook', 'ses.subscription_confirmed', null, { topic: msg.TopicArn });
  log.info('SNS subscription confirmed');
  return { status: 200, message: 'subscription confirmed' };
}

function snsUrl(value: string, host?: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const allowed = host === undefined ? SNS_HOST_RE.test(url.hostname) : url.hostname === host;
    return allowed ? url : null;
  } catch {
    return null;
  }
}

/** Throws unless `pem` is an X.509 certificate that is valid at `now`. */
export function checkSnsCertificate(pem: string, now: Date = new Date()): void {
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    throw new Error('not a certificate');
  }
  if (now < cert.validFromDate || now > cert.validToDate) throw new Error('the certificate is not valid at this time');
}

async function fetchSnsCert(url: string): Promise<string> {
  if (!isValidSnsCertUrl(url)) throw new Error('not an Amazon SNS certificate address');
  const cached = certCache.get(url);
  if (cached) {
    checkSnsCertificate(cached);
    return cached;
  }
  const pem = (await download(url, MAX_CERT_BYTES)).toString('utf8');
  checkSnsCertificate(pem);
  if (certCache.size >= 20) certCache.clear();
  certCache.set(url, pem);
  return pem;
}

async function visit(url: string): Promise<void> {
  await download(url, MAX_CERT_BYTES);
}

/** HTTPS GET with a 5 second limit for the whole request and a size cap. No redirects. */
function download(url: string, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode ?? 'error'}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error('response too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error('timed out')), FETCH_TIMEOUT_MS);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// SES events (identity notifications use notificationType; configuration sets use eventType)
// ---------------------------------------------------------------------------

function handleSesEvent(store: Store, event: Json): string {
  const kind = text(event.notificationType) ?? text(event.eventType);
  const mail = record(event.mail);
  const ids = messageIds(mail);
  let count = 0;
  if (kind === 'Bounce') {
    const bounce = record(event.bounce);
    const type = text(bounce?.bounceType) ?? 'Undetermined';
    const detail = `${type}/${text(bounce?.bounceSubType) ?? 'unknown'}`.slice(0, 100);
    for (const email of addresses(bounce?.bouncedRecipients, 'emailAddress')) {
      if (type === 'Permanent') recordEvent(store, ids, email, 'hard_bounce', detail, 'hard_bounce');
      else recordEvent(store, ids, email, 'soft_bounce', detail, null);
      count += 1;
    }
  } else if (kind === 'Complaint') {
    const complaint = record(event.complaint);
    const feedback = text(complaint?.complaintFeedbackType);
    if (feedback === 'not-spam') return 'ignored: not-spam feedback';
    for (const email of addresses(complaint?.complainedRecipients, 'emailAddress')) {
      recordEvent(store, ids, email, 'complaint', feedback ?? 'complaint', 'complaint');
      count += 1;
    }
  } else if (kind === 'Delivery') {
    for (const email of addresses(record(event.delivery)?.recipients, null)) {
      recordEvent(store, ids, email, 'delivery', null, null);
      count += 1;
    }
  } else {
    return `ignored: ${kind ?? 'unknown'} event`;
  }
  log.info('SES event recorded', { type: kind, recipients: count });
  return `recorded ${count} ${kind.toLowerCase()} event${count === 1 ? '' : 's'}`;
}

function recordEvent(
  store: Store,
  ids: string[],
  email: string,
  type: EmailEventType,
  detail: string | null,
  suppressAs: 'hard_bounce' | 'complaint' | null,
): void {
  store.tx(() => {
    const recipient = findRecipient(store, ids, email);
    // A complaint also withdraws the person's consent (the store does that for this reason).
    if (suppressAs) store.suppress({ email }, suppressAs, detail, 'ses');
    store.addEvent({
      campaignId: recipient?.campaignId ?? null,
      contactId: recipient?.contactId ?? null,
      email,
      type,
      detail,
    });
  });
}

/** The send this event is about: by Message-ID first, else the latest email we sent to the address. */
function findRecipient(store: Store, ids: string[], email: string): Recipient | null {
  for (const id of ids) {
    const found = store.findRecipientByMessageId(id);
    if (found && found.email === email) return found;
  }
  return store.findLatestSentRecipientByEmail(email);
}

function messageIds(mail: Json | null): string[] {
  const common = record(mail?.commonHeaders);
  return [text(common?.messageId), text(mail?.messageId)]
    .filter((id): id is string => id !== null)
    .map((id) => id.trim().replace(/^<+|>+$/g, ''))
    .filter(Boolean);
}

/** Valid, normalized addresses from a list of strings or of objects with `key`. */
function addresses(list: unknown, key: string | null): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list.slice(0, MAX_RECIPIENTS)) {
    const raw = key === null ? item : record(item)?.[key];
    const address = typeof raw === 'string' ? addressOf(raw) : null;
    if (address) out.add(normalizeEmail(address));
  }
  return [...out];
}

function parseBody(body: unknown): Json | null {
  if (Buffer.isBuffer(body)) return parseJson(body.toString('utf8'));
  if (typeof body === 'string') return parseJson(body);
  return record(body);
}

function parseJson(value: unknown): Json | null {
  if (typeof value !== 'string' || value.length > MAX_BODY_CHARS) return null;
  try {
    return record(JSON.parse(value));
  } catch {
    return null;
  }
}

function record(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
