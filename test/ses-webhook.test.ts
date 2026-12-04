import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import type { Store } from '../src/db/store.js';
import type { NewCampaign } from '../src/types.js';
import { snsHostOf } from '../src/util/urls.js';
import { checkSnsCertificate, handleSnsMessage, isValidSnsCertUrl, verifySnsSignature } from '../src/webhooks/ses.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const TOPIC = 'arn:aws:sns:ap-south-1:123456789012:ses-events';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
/** The webhook's clock: a few minutes after the notifications below were published. */
const NOW = new Date('2026-12-08T06:05:00.000Z');
let messageCount = 0;
const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const other = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

type Msg = Record<string, string>;

/** The string AWS signs (SNS docs): these keys in this order, each as "Key\nValue\n". */
function canonical(msg: Msg): string {
  const order =
    msg.Type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return order.filter((k) => msg[k] !== undefined).map((k) => `${k}\n${msg[k]}\n`).join('');
}

function signed(msg: Msg, version: '1' | '2' = '2', privateKey: string = keys.privateKey): Msg {
  const signature = sign(version === '1' ? 'sha1' : 'sha256', Buffer.from(canonical(msg), 'utf8'), privateKey).toString('base64');
  return { ...msg, SignatureVersion: version, Signature: signature, SigningCertURL: CERT_URL, UnsubscribeURL: 'https://sns.ap-south-1.amazonaws.com/?Action=Unsubscribe' };
}

/** A signed notification with a MessageId of its own, as SNS sends them. */
function notification(sesEvent: unknown, extra: Msg = {}): Msg {
  messageCount += 1;
  return signed({
    Type: 'Notification',
    MessageId: `a1b2c3d4-0000-4000-8000-${String(messageCount).padStart(12, '0')}`,
    TopicArn: TOPIC,
    Message: JSON.stringify(sesEvent),
    Timestamp: '2026-12-08T06:00:00.000Z',
    ...extra,
  });
}

function mail(messageId: string, to: string): Record<string, unknown> {
  return {
    timestamp: '2026-12-08T05:31:00.000Z',
    messageId: '0109019a-ses-id-000000',
    source: 'hello@mail.example.com',
    destination: [to],
    commonHeaders: { from: ['Example Platform <hello@mail.example.com>'], to: [to], messageId, subject: 'Find any fabric in seconds' },
  };
}

function newCampaign(): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'sending',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '' },
    writer: 'offline-template',
  };
}

interface Setup {
  store: Store;
  cfg: Config;
  campaignId: number;
  priya: number;
  fetched: string[];
  confirmed: string[];
  handle: (body: unknown) => Promise<{ status: number; message: string }>;
  events: () => Array<{ type: string; campaign_id: number | null; contact_id: number | null }>;
}

function setUp(env: Record<string, string> = { SES_SNS_TOPIC_ARN: TOPIC }): Setup {
  const store = memoryStore();
  const cfg = testConfig(env);
  const { id: priya } = store.upsertContact({ email: 'priya@example.com', segment: 'fashion' });
  store.setConsent(priya, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
  const campaign = store.createCampaign(newCampaign());
  store.insertRecipients(campaign.id, [{ contactId: priya, email: 'priya@example.com', firstName: 'Priya', consentAt: null, wave: 1 }]);
  store.markSent(campaign.id, priya, 'abc123@mail.example.com', '2026-12-08');
  const fetched: string[] = [];
  const confirmed: string[] = [];
  return {
    store,
    cfg,
    campaignId: campaign.id,
    priya,
    fetched,
    confirmed,
    handle: (body) =>
      handleSnsMessage(
        {
          store,
          cfg,
          fetchCert: async (url) => {
            fetched.push(url);
            return keys.publicKey;
          },
          confirm: async (url) => {
            confirmed.push(url);
          },
          now: NOW,
        },
        body,
      ),
    events: () => store.db.prepare('SELECT type, campaign_id, contact_id FROM email_events ORDER BY id').all() as Array<{ type: string; campaign_id: number | null; contact_id: number | null }>,
  };
}

describe('certificate address', () => {
  it('accepts only https .pem files on Amazon SNS hosts', () => {
    expect(isValidSnsCertUrl(CERT_URL)).toBe(true);
    expect(isValidSnsCertUrl('https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-x.pem')).toBe(true);
    expect(isValidSnsCertUrl('http://sns.ap-south-1.amazonaws.com/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('https://sns.ap-south-1.amazonaws.com.evil.example/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('https://evil.example/sns.ap-south-1.amazonaws.com/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('https://s3.amazonaws.com/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('https://sns.ap-south-1.amazonaws.com/cert.txt')).toBe(false);
    expect(isValidSnsCertUrl('https://user@sns.ap-south-1.amazonaws.com/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('https://sns.ap-south-1.amazonaws.com:8443/cert.pem')).toBe(false);
    expect(isValidSnsCertUrl('not a url')).toBe(false);
  });

  it('never accepts an S3 bucket or another Amazon service named "sns"', () => {
    for (const host of ['sns.s3.amazonaws.com', 'sns.s3-us-west-2.amazonaws.com', 'sns.s3-external-1.amazonaws.com', 'sns.execute-api.amazonaws.com']) {
      expect(isValidSnsCertUrl(`https://${host}/x.pem`), host).toBe(false);
    }
  });

  it('accepts only the SNS host of the topic\'s own region once the topic is known', () => {
    expect(snsHostOf(TOPIC)).toBe('sns.ap-south-1.amazonaws.com');
    expect(snsHostOf('arn:aws-cn:sns:cn-north-1:123456789012:ses-events')).toBe('sns.cn-north-1.amazonaws.com.cn');
    expect(snsHostOf('arn:aws-us-gov:sns:us-gov-west-1:123456789012:ses-events')).toBe('sns.us-gov-west-1.amazonaws.com');
    for (const bad of ['', 'ses-events', 'arn:aws:sqs:ap-south-1:123456789012:ses-events', 'arn:aws:sns:s3:123456789012:ses-events', 'arn:aws:sns:ap-south-1:1234:ses-events']) {
      expect(snsHostOf(bad), bad).toBeNull();
    }
    const host = 'sns.ap-south-1.amazonaws.com';
    expect(isValidSnsCertUrl(CERT_URL, host)).toBe(true);
    expect(isValidSnsCertUrl('https://sns.us-east-1.amazonaws.com/SimpleNotificationService-x.pem', host)).toBe(false);
    expect(isValidSnsCertUrl('https://sns.ap-south-1.amazonaws.com./SimpleNotificationService-x.pem', host)).toBe(false);
  });

  it('uses a downloaded certificate only while it is valid', () => {
    const pem = readFileSync('test/fixtures/sns-test-cert.pem', 'utf8'); // valid from 1 Jan 2026 to 1 Jan 2027
    expect(() => checkSnsCertificate(pem, new Date('2026-06-01T00:00:00Z'))).not.toThrow();
    expect(() => checkSnsCertificate(pem, new Date('2025-12-31T00:00:00Z'))).toThrow('not valid at this time');
    expect(() => checkSnsCertificate(pem, new Date('2027-01-02T00:00:00Z'))).toThrow('not valid at this time');
    expect(() => checkSnsCertificate(keys.publicKey, NOW)).toThrow('not a certificate');
    expect(() => checkSnsCertificate('<html>not found</html>', NOW)).toThrow('not a certificate');
  });
});

describe('verifySnsSignature', () => {
  const fetchCert = async (): Promise<string> => keys.publicKey;

  it('accepts genuine version 1 (SHA1) and version 2 (SHA256) signatures, with or without a subject', async () => {
    const base: Msg = { Type: 'Notification', MessageId: 'm1', TopicArn: TOPIC, Message: '{"a":1}', Timestamp: '2026-12-08T06:00:00.000Z' };
    expect(await verifySnsSignature(signed(base, '1'), fetchCert)).toBe(true);
    expect(await verifySnsSignature(signed(base, '2'), fetchCert)).toBe(true);
    expect(await verifySnsSignature(signed({ ...base, Subject: 'Amazon SES Email Event Notification' }), fetchCert)).toBe(true);
  });

  it('rejects tampering, other keys, unknown versions and certificates from elsewhere', async () => {
    const good = signed({ Type: 'Notification', MessageId: 'm1', TopicArn: TOPIC, Message: '{"a":1}', Timestamp: '2026-12-08T06:00:00.000Z' });
    expect(await verifySnsSignature({ ...good, Message: '{"a":2}' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...good, Subject: 'added later' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...good, SignatureVersion: '3' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature({ ...good, Signature: '' }, fetchCert)).toBe(false);
    expect(await verifySnsSignature(good, async () => other.publicKey)).toBe(false);
    expect(await verifySnsSignature(good, async () => { throw new Error('network down'); })).toBe(false);
    let fetched = false;
    const spy = async (): Promise<string> => {
      fetched = true;
      return keys.publicKey;
    };
    expect(await verifySnsSignature({ ...good, SigningCertURL: 'https://evil.example/cert.pem' }, spy)).toBe(false);
    expect(fetched).toBe(false);
  });
});

describe('handleSnsMessage', () => {
  it('answers 404 until a topic is configured', async () => {
    const s = setUp({});
    expect(await s.handle(notification({ notificationType: 'Delivery' }))).toEqual({ status: 404, message: 'webhook not configured' });
  });

  it('refuses malformed bodies, other topics and bad signatures', async () => {
    const s = setUp();
    expect((await s.handle('not json')).status).toBe(400);
    expect((await s.handle({ hello: 'world' })).status).toBe(400);
    expect((await s.handle({ ...notification({}), Type: 'Something' })).status).toBe(400);
    const otherTopic = signed({ Type: 'Notification', MessageId: 'm', TopicArn: 'arn:aws:sns:ap-south-1:999999999999:other', Message: '{}', Timestamp: '2026-12-08T06:00:00.000Z' });
    expect(await s.handle(otherTopic)).toEqual({ status: 403, message: 'wrong topic' });
    const bounce = notification({ notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'priya@example.com' }] }, mail: mail('<abc123@mail.example.com>', 'priya@example.com') });
    expect(await s.handle({ ...bounce, Message: bounce.Message?.replace('Permanent', 'Permanent ') })).toEqual({ status: 403, message: 'bad signature' });
    expect(await s.handle({ ...bounce, SigningCertURL: 'https://evil.example/cert.pem' })).toEqual({ status: 403, message: 'bad signature' });
    // Signed, but with a certificate from SNS in another region than the topic.
    expect(await s.handle({ ...bounce, SigningCertURL: 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem' })).toEqual({ status: 403, message: 'bad signature' });
    expect(s.fetched).toEqual([CERT_URL]);
    expect(s.store.isSuppressed('priya@example.com')).toBe(false);
    expect(s.events()).toEqual([]);
  });

  it('confirms the subscription only for an Amazon SNS address', async () => {
    const s = setUp();
    const subscribeUrl = 'https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=t';
    const base: Msg = {
      Type: 'SubscriptionConfirmation',
      MessageId: 'c1',
      Token: 't0ken',
      TopicArn: TOPIC,
      Message: 'You have chosen to subscribe to the topic.',
      SubscribeURL: subscribeUrl,
      Timestamp: '2026-12-08T06:00:00.000Z',
    };
    expect(await s.handle(JSON.stringify(signed(base, '1')))).toEqual({ status: 200, message: 'subscription confirmed' });
    expect(s.confirmed).toEqual([subscribeUrl]);
    expect(s.fetched).toEqual([CERT_URL]);
    expect(s.store.auditLog()[0]?.action).toBe('ses.subscription_confirmed');

    // Correctly signed, but the address to visit is not the topic's SNS host.
    const sneaky = signed({ ...base, SubscribeURL: 'https://evil.example/confirm' });
    expect((await s.handle(sneaky)).status).toBe(400);
    const otherRegion = signed({ ...base, SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=t' });
    expect(await s.handle(otherRegion)).toEqual({ status: 400, message: 'SubscribeURL is not the SNS address of the topic' });
    expect(s.confirmed).toHaveLength(1);
  });

  it('puts a permanent bounce on the "do not email" list, linked to the send by Message-ID', async () => {
    const s = setUp();
    const body = notification({
      notificationType: 'Bounce',
      bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: 'Priya@Example.com', diagnosticCode: 'smtp; 550 5.1.1 user unknown' }] },
      mail: mail('<abc123@mail.example.com>', 'priya@example.com'),
    });
    expect(await s.handle(body)).toEqual({ status: 200, message: 'recorded 1 bounce event' });
    expect(s.store.isSuppressed('priya@example.com')).toBe(true);
    expect(s.store.suppressionCounts().hard_bounce).toBe(1);
    expect(s.events()).toEqual([{ type: 'hard_bounce', campaign_id: s.campaignId, contact_id: s.priya }]);
    expect(s.store.campaignStats(s.campaignId).hardBounces).toBe(1);
    // A hard bounce does not change consent; the list entry is what stops future sends.
    expect(s.store.getConsent(s.priya)?.status).toBe('granted');
  });

  it('records a transient bounce from a configuration-set event without suppressing', async () => {
    const s = setUp();
    const body = notification({
      eventType: 'Bounce',
      bounce: { bounceType: 'Transient', bounceSubType: 'MailboxFull', bouncedRecipients: [{ emailAddress: 'priya@example.com' }] },
      mail: mail('<abc123@mail.example.com>', 'priya@example.com'),
    });
    expect((await s.handle(body)).status).toBe(200);
    expect(s.store.isSuppressed('priya@example.com')).toBe(false);
    expect(s.events()).toEqual([{ type: 'soft_bounce', campaign_id: s.campaignId, contact_id: s.priya }]);
  });

  it('turns a complaint into a "do not email" entry and withdraws consent', async () => {
    const s = setUp();
    // The Message-ID is unknown here, so the latest send to the address is used.
    const body = notification({
      notificationType: 'Complaint',
      complaint: { complainedRecipients: [{ emailAddress: 'priya@example.com' }], complaintFeedbackType: 'abuse' },
      mail: mail('<unknown@mail.example.com>', 'priya@example.com'),
    });
    expect(await s.handle(body)).toEqual({ status: 200, message: 'recorded 1 complaint event' });
    expect(s.store.suppressionCounts().complaint).toBe(1);
    expect(s.store.getConsent(s.priya)?.status).toBe('withdrawn');
    expect(s.events()).toEqual([{ type: 'complaint', campaign_id: s.campaignId, contact_id: s.priya }]);
    expect(s.store.campaignStats(s.campaignId).complaints).toBe(1);
  });

  it('counts a complaint that SNS delivers twice only once', async () => {
    const s = setUp();
    const body = notification({
      notificationType: 'Complaint',
      complaint: { complainedRecipients: [{ emailAddress: 'priya@example.com' }], complaintFeedbackType: 'abuse' },
      mail: mail('<abc123@mail.example.com>', 'priya@example.com'),
    });
    expect(await s.handle(body)).toEqual({ status: 200, message: 'recorded 1 complaint event' });
    expect(await s.handle(body)).toEqual({ status: 200, message: 'duplicate' });
    expect(s.events()).toEqual([{ type: 'complaint', campaign_id: s.campaignId, contact_id: s.priya }]);
    expect(s.store.complaintStats30d(NOW)).toEqual({ sent: 1, complaints: 1 });
    expect(s.store.campaignStats(s.campaignId).complaints).toBe(1);
  });

  it('ignores a notification published more than 30 days ago', async () => {
    const s = setUp();
    const old = notification(
      { notificationType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: 'priya@example.com' }] }, mail: mail('<abc123@mail.example.com>', 'priya@example.com') },
      { Timestamp: '2026-11-07T06:00:00.000Z' },
    );
    expect(await s.handle(old)).toEqual({ status: 200, message: 'ignored: older than 30 days' });
    expect(s.events()).toEqual([]);
    expect(s.store.isSuppressed('priya@example.com')).toBe(false);
  });

  it('records deliveries and ignores other event types', async () => {
    const s = setUp();
    const delivery = notification({ eventType: 'Delivery', delivery: { recipients: ['priya@example.com'], smtpResponse: '250 ok' }, mail: mail('abc123@mail.example.com', 'priya@example.com') });
    expect((await s.handle(delivery)).status).toBe(200);
    expect(s.events()).toEqual([{ type: 'delivery', campaign_id: s.campaignId, contact_id: s.priya }]);
    expect(await s.handle(notification({ eventType: 'Open', mail: mail('abc123@mail.example.com', 'priya@example.com') }))).toEqual({ status: 200, message: 'ignored: Open event' });
    const plain = signed({ Type: 'Notification', MessageId: 'm9', TopicArn: TOPIC, Message: 'Hello from the SNS console', Timestamp: '2026-12-08T06:00:00.000Z' });
    expect(await s.handle(plain)).toEqual({ status: 200, message: 'ignored: not an SES event' });
    expect(s.events()).toHaveLength(1);
  });

  it('records a bounce for an address we cannot match to a send', async () => {
    const s = setUp();
    const body = notification({
      notificationType: 'Bounce',
      bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'stranger@example.com' }, { emailAddress: 'not an address' }] },
      mail: mail('<nothing@mail.example.com>', 'stranger@example.com'),
    });
    expect(await s.handle(body)).toEqual({ status: 200, message: 'recorded 1 bounce event' });
    expect(s.store.isSuppressed('stranger@example.com')).toBe(true);
    expect(s.events()).toEqual([{ type: 'hard_bounce', campaign_id: null, contact_id: null }]);
  });
});
