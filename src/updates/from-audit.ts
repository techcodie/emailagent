/**
 * Turns audit entries into updates. Called inside Store.audit, so the command line, the scheduler,
 * Claude and the app all appear in one timeline. Titles come from current rows (subject, counts,
 * first names) and never hold an email address. It never throws: an update is a nice-to-have, the
 * audit entry is the record.
 */
import type { UpdateKind, UpdateTone } from '../api/contract.js';
import type { AuditEntry } from '../types.js';
import { log } from '../util/log.js';
import { formatLocal } from '../util/time.js';
import { publishUpdate, type NewUpdate, type UpdatesDb } from './publish.js';

type Row = Record<string, unknown>;
type Detail = Record<string, unknown>;

/** What one audit action becomes; null for actions that are not worth an update. */
type Mapper = (ctx: MapContext) => Array<Omit<NewUpdate, 'dedupeKey'>> | null;

interface MapContext {
  db: UpdatesDb;
  entry: AuditEntry;
  detail: Detail;
  who: string | null;
  subject: string;
}

export function updateFromAudit(store: UpdatesDb, entry: AuditEntry): void {
  try {
    const mapper = MAPPERS[entry.action];
    if (!mapper) return;
    const detail = isRecord(entry.detail) ? entry.detail : {};
    const ctx: MapContext = { db: store, entry, detail, who: displayActor(store, entry.actor), subject: subjectOf(store, entry.campaignId) };
    const updates = mapper(ctx) ?? [];
    updates.forEach((u, i) => {
      publishUpdate(store, {
        actor: ctx.who,
        campaignId: entry.campaignId,
        ...u,
        at: entry.createdAt,
        dedupeKey: i === 0 ? `audit:${entry.id}` : `audit:${entry.id}:${i}`,
      });
    });
  } catch (err) {
    log.warn('update not saved', { action: entry.action, error: err instanceof Error ? err.message : 'unknown' });
  }
}

const emailHref = (id: number | null): string | null => (id === null ? null : `/emails/${id}`);

function one(kind: UpdateKind, tone: UpdateTone, title: string, extra: Partial<NewUpdate> = {}): Mapper {
  return (ctx) => [{ kind, tone, title, href: emailHref(ctx.entry.campaignId), ...extra }];
}

const MAPPERS: Record<string, Mapper> = {
  'campaign.draft': (ctx) => {
    const href = emailHref(ctx.entry.campaignId);
    if (ctx.detail.verdict === 'pass') {
      return [
        { kind: 'email.drafted', tone: 'neutral', title: `Draft written: "${ctx.subject}"`, href },
        { kind: 'email.checks_passed', tone: 'good', title: 'Checks passed', href },
      ];
    }
    return [{ kind: 'email.blocked', tone: 'attention', title: `Draft stopped: ${firstBlock(ctx) ?? 'the checks found a problem'}`, href }];
  },
  'run.draft': (ctx) => {
    if (ctx.detail.outcome !== 'failed') return null;
    const note = runNote(ctx.db, ctx.detail.runId);
    return [{ kind: 'email.draft_failed', tone: 'problem', title: "This week's draft could not be written", body: note, href: '/emails' }];
  },
  'campaign.client_draft': (ctx) => [
    { kind: 'email.drafted', tone: 'neutral', title: `Draft written with Claude: "${ctx.subject}"`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.edit': (ctx) => [
    { kind: 'email.edited', tone: 'neutral', title: `Draft changed by ${ctx.who ?? 'a team member'}`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.request_approval': (ctx) => [
    { kind: 'email.approval_requested', tone: 'attention', title: `Waiting for your OK: "${ctx.subject}"`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.approve': (ctx) => {
    const sendAt = typeof ctx.detail.sendAt === 'string' ? ctx.detail.sendAt : null;
    const when = sendAt ? ` Sends ${formatLocal(new Date(sendAt), timezoneOf(ctx.db))}` : '';
    return [{ kind: 'email.approved', tone: 'good', title: `Approved by ${ctx.who ?? 'an approver'}.${when}`, href: emailHref(ctx.entry.campaignId) }];
  },
  'campaign.reject': (ctx) => {
    const note = text(ctx.detail.note);
    return [{ kind: 'email.rejected', tone: 'neutral', title: note ? `Not approved: ${note}` : 'Not approved', href: emailHref(ctx.entry.campaignId) }];
  },
  'campaign.expire': one('email.expired', 'neutral', 'Approval time ran out'),
  'campaign.test_send': one('email.test_sent', 'neutral', 'Test sent'),
  'campaign.start_sending': one('email.sending_started', 'neutral', 'Sending started'),
  'campaign.wave_done': (ctx) => {
    const wave = Number(ctx.detail.wave ?? 1);
    const sent = Number(ctx.detail.sent ?? 0);
    return [{ kind: 'email.wave_sent', tone: 'good', title: `Wave ${wave} sent to ${sent} ${sent === 1 ? 'person' : 'people'}`, href: emailHref(ctx.entry.campaignId) }];
  },
  'campaign.daily_cap': (ctx) => {
    const at = typeof ctx.detail.continuesAt === 'string' ? new Date(ctx.detail.continuesAt) : null;
    const day = at && !Number.isNaN(at.getTime()) ? weekdayName(at, timezoneOf(ctx.db)) : 'the next sending day';
    return [{ kind: 'email.daily_cap', tone: 'neutral', title: `Today's limit reached. The rest go on ${day}`, href: emailHref(ctx.entry.campaignId) }];
  },
  'campaign.pause': (ctx) => [
    { kind: 'email.paused', tone: 'problem', title: `Paused: ${text(ctx.detail.reason) ?? 'stopped by a person'}`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.late_limit': (ctx) => [
    { kind: 'email.late_limit', tone: 'problem', title: `Paused: ${text(ctx.detail.reason) ?? 'a safety limit was reached'}`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.resume': (ctx) => [
    { kind: 'email.resumed', tone: 'good', title: `Resumed by ${ctx.who ?? 'a team member'}`, href: emailHref(ctx.entry.campaignId) },
  ],
  'campaign.cancel': one('email.cancelled', 'neutral', 'Cancelled'),
  'campaign.sent': (ctx) => {
    const sent = Number(ctx.detail.sent ?? 0);
    return [{ kind: 'email.finished', tone: 'good', title: `Finished: sent to ${sent} ${sent === 1 ? 'person' : 'people'}`, href: emailHref(ctx.entry.campaignId) }];
  },
  'sending.stop_all': (ctx) => [
    { kind: 'sending.stopped', tone: 'problem', title: `All sending stopped: ${text(ctx.detail.reason) ?? 'no reason given'}`, href: '/settings/sending', campaignId: null },
  ],
  'sending.resume_all': () => [{ kind: 'sending.resumed', tone: 'good', title: 'Sending switched back on', href: '/settings/sending', campaignId: null }],
  'contact.unsubscribe': (ctx) => {
    const contactId = numberOr(ctx.detail.contactId);
    return [{ kind: 'contact.unsubscribed', tone: 'neutral', title: `${firstName(ctx.db, contactId) ?? 'Someone'} unsubscribed`, contactId, href: contactHref(contactId) }];
  },
  'suppression.add': (ctx) => {
    const contactId = numberOr(ctx.detail.contactId);
    const name = firstName(ctx.db, contactId);
    const reason = ctx.detail.reason;
    const href = contactHref(contactId);
    if (reason === 'hard_bounce') return [{ kind: 'contact.bounced', tone: 'attention', title: `${name ? `${name}'s address` : 'An address'} bounced. Added to Do not email`, contactId, href }];
    if (reason === 'complaint') return [{ kind: 'contact.complained', tone: 'attention', title: `${name ?? 'Someone'} marked an email as spam. Added to Do not email`, contactId, href }];
    return [{ kind: 'contact.do_not_email', tone: 'attention', title: `${name ?? 'A contact'} added to Do not email`, contactId, href }];
  },
  'contact.erase': () => [{ kind: 'contact.erased', tone: 'neutral', title: "A contact's details were erased", href: '/contacts' }],
  'contacts.import': (ctx) => {
    const saved = Number(ctx.detail.created ?? 0) + Number(ctx.detail.updated ?? 0);
    const canEmail = Number(ctx.detail.trackA ?? 0);
    return [{ kind: 'contacts.imported', tone: 'good', title: `${saved} contacts imported (${canEmail} can be emailed)`, href: '/contacts' }];
  },
  'report.weekly': () => [{ kind: 'report.ready', tone: 'neutral', title: 'Weekly report ready', href: '/emails' }],
  'reply.sent': (ctx) => {
    const threadId = numberOr(ctx.detail.threadId);
    const contactId = numberOr(ctx.detail.contactId);
    const name = firstName(ctx.db, contactId);
    return [{ kind: 'reply.sent', tone: 'neutral', title: name ? `Reply sent to ${name}` : 'Reply sent', threadId, contactId, href: threadId === null ? '/inbox' : `/inbox/${threadId}` }];
  },
  'feature.save': (ctx) => {
    const name = text(ctx.detail.name) ?? 'A feature';
    const created = ctx.detail.created === true;
    return [{ kind: created ? 'feature.added' : 'feature.changed', tone: 'neutral', title: created ? `Feature added: ${name}` : `Feature changed: ${name}`, href: '/features' }];
  },
  'feature.live': (ctx) => {
    const name = text(ctx.detail.name) ?? 'A feature';
    return [{ kind: 'feature.changed', tone: 'neutral', title: ctx.detail.live === true ? `${name} is live` : `${name} is no longer live`, href: '/features' }];
  },
  'settings.change': (ctx) => [
    { kind: 'settings.changed', tone: 'neutral', title: `Settings changed: ${text(ctx.detail.section) ?? 'general'}`, href: '/settings' },
  ],
  'team.change': () => [{ kind: 'team.changed', tone: 'neutral', title: 'Team changed', href: '/settings/team' }],
  'oauth.grant': (ctx) => [
    { kind: 'claude.connected', tone: 'good', title: `Claude connected${text(ctx.detail.clientName) ? ` (${text(ctx.detail.clientName)})` : ''}`, href: '/settings/connected-apps' },
  ],
  'oauth.revoke': () => [{ kind: 'claude.disconnected', tone: 'neutral', title: 'A connected Claude app was removed', href: '/settings/connected-apps' }],
  'demo.load': () => [{ kind: 'demo.loaded', tone: 'neutral', title: 'Demo data loaded', href: '/' }],
};

/** Who did it, in words for the timeline. Never an email address. */
export function displayActor(store: UpdatesDb, actor: string): string | null {
  const app = /^app \((.+)\)$/.exec(actor);
  if (app?.[1]) return app[1];
  if (/^claude \(/.test(actor) || actor === 'mcp-client') return 'Claude (connected app)';
  if (actor === 'cli' || actor.startsWith('cli (')) return 'Command line';
  if (actor.includes('@')) {
    // The emailed approval link records the approver's address: show their name instead.
    const row = store.db.prepare('SELECT name FROM users WHERE email = ? COLLATE NOCASE').get(actor) as Row | undefined;
    return row ? String(row.name) : 'An approver';
  }
  return 'Automatic';
}

function subjectOf(store: UpdatesDb, campaignId: number | null): string {
  if (campaignId === null) return '';
  const row = store.db.prepare('SELECT subject FROM campaigns WHERE id = ?').get(campaignId) as Row | undefined;
  return row ? String(row.subject) : `email ${campaignId}`;
}

function firstBlock(ctx: MapContext): string | null {
  if (ctx.entry.campaignId === null) return null;
  const row = ctx.db.db.prepare('SELECT qa FROM campaigns WHERE id = ?').get(ctx.entry.campaignId) as Row | undefined;
  if (!row || typeof row.qa !== 'string') return null;
  try {
    const qa = JSON.parse(row.qa) as { checks?: Array<{ level?: string; message?: string }> };
    const block = qa.checks?.find((c) => c.level === 'block') ?? qa.checks?.find((c) => c.level === 'fix');
    return block?.message ?? null;
  } catch {
    return null;
  }
}

function runNote(store: UpdatesDb, runId: unknown): string | null {
  if (typeof runId !== 'number') return null;
  const row = store.db.prepare('SELECT note FROM runs WHERE id = ?').get(runId) as Row | undefined;
  return row && typeof row.note === 'string' ? row.note : null;
}

function firstName(store: UpdatesDb, contactId: number | null): string | null {
  if (contactId === null) return null;
  const row = store.db.prepare('SELECT name FROM contacts WHERE id = ?').get(contactId) as Row | undefined;
  const name = row && typeof row.name === 'string' ? row.name.trim().split(/\s+/)[0] : '';
  return name && !name.includes('@') ? name : null;
}

/** The company's time zone: the server's environment first, then the saved setting. */
function timezoneOf(store: UpdatesDb): string {
  const env = process.env.TIMEZONE?.trim();
  if (env) return env;
  const row = store.db.prepare("SELECT value FROM settings WHERE key = 'TIMEZONE'").get() as Row | undefined;
  return row ? String(row.value) : 'Asia/Kolkata';
}

function weekdayName(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(date);
  }
}

const contactHref = (id: number | null): string | null => (id === null ? null : `/contacts/${id}`);

function numberOr(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function isRecord(v: unknown): v is Detail {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

