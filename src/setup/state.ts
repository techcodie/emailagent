/**
 * Where the owner is in the setup wizard. A step is done when its data is saved (or the owner
 * pressed Continue), skipped when they chose "Skip for now", and "from the server" when the
 * server's environment already sets what it asks for.
 */
import type { FastifyRequest } from 'fastify';
import type { SetupState, SetupStep, SetupStepId, SetupStepStatus, SetupSummary } from '../api/contract.js';
import { listUsers } from '../auth/users.js';
import type { Runtime } from '../runtime.js';
import { hasOwner, isLoopbackAddress } from '../settings/first-run.js';
import { claudeView, companyView, emailView, scheduleView } from '../settings/views.js';

type Row = Record<string, unknown>;

export const STEP_ORDER: readonly SetupStepId[] = ['owner', 'company', 'email', 'claude', 'approvers', 'schedule', 'contacts', 'features', 'done'];

/** Steps "Skip for now" may leave out. The owner and the company are needed for every email. */
export const SKIPPABLE: ReadonlySet<SetupStepId> = new Set(['email', 'claude', 'approvers', 'schedule', 'contacts', 'features']);

/** Environment variables that answer a step on a server set up by hand. */
const FROM_SERVER: Partial<Record<SetupStepId, readonly string[]>> = {
  company: ['PLATFORM_NAME', 'SITE_URL', 'COMPANY_LEGAL_NAME', 'POSTAL_ADDRESS'],
  email: ['MAIL_FROM', 'MAIL_TRANSPORT'],
  claude: ['LLM_PROVIDER'],
  approvers: ['APPROVER_EMAILS'],
  schedule: ['DRAFT_CRON', 'SEND_SLOTS_CRON'],
};

function metaList(rt: Runtime, key: string): SetupStepId[] {
  const raw = rt.store.getMeta(key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is SetupStepId => typeof s === 'string' && (STEP_ORDER as readonly string[]).includes(s)) : [];
  } catch {
    return [];
  }
}

function setMetaList(rt: Runtime, key: string, list: readonly SetupStepId[]): void {
  rt.store.setMeta(key, JSON.stringify([...new Set(list)]));
}

/** Remembers that the owner finished a step (Continue). */
export function markStepDone(rt: Runtime, step: SetupStepId): void {
  setMetaList(rt, 'setup_done', [...metaList(rt, 'setup_done'), step]);
  setMetaList(rt, 'setup_skipped', metaList(rt, 'setup_skipped').filter((s) => s !== step));
}

export function markStepSkipped(rt: Runtime, step: SetupStepId): void {
  setMetaList(rt, 'setup_skipped', [...metaList(rt, 'setup_skipped'), step]);
}

function savedSetting(rt: Runtime, key: string): boolean {
  return rt.store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key) !== undefined;
}

function count(rt: Runtime, sql: string): number {
  return Number((rt.store.db.prepare(sql).get() as Row).n);
}

function statusOf(rt: Runtime, step: SetupStepId, done: ReadonlySet<SetupStepId>, skipped: ReadonlySet<SetupStepId>): SetupStepStatus {
  if (step === 'owner') return hasOwner(rt.store) ? 'done' : 'todo';
  if (step === 'done') return rt.store.getMeta('setup_completed_at') || rt.demo ? 'done' : 'todo';
  if (done.has(step)) return 'done';
  if (step === 'company' && savedSetting(rt, 'PLATFORM_NAME')) return 'done';
  if (step === 'email' && savedSetting(rt, 'MAIL_TRANSPORT')) return 'done';
  if (step === 'claude' && savedSetting(rt, 'LLM_PROVIDER')) return 'done';
  if (step === 'contacts' && count(rt, 'SELECT COUNT(*) AS n FROM contacts') > 0) return 'done';
  if (step === 'features' && count(rt, 'SELECT COUNT(*) AS n FROM features') > 0) return 'done';
  const env = FROM_SERVER[step];
  if (env && env.every((k) => (rt.env[k] ?? '').trim() !== '')) return 'from_server';
  if (skipped.has(step)) return 'skipped';
  return 'todo';
}

export function setupSteps(rt: Runtime): SetupStep[] {
  const done = new Set(metaList(rt, 'setup_done'));
  const skipped = new Set(metaList(rt, 'setup_skipped'));
  return STEP_ORDER.map((id) => ({ id, status: statusOf(rt, id, done, skipped) }));
}

export function setupSummary(rt: Runtime, ip: string): SetupSummary {
  const needsOwner = !hasOwner(rt.store);
  const complete = !needsOwner && rt.setupComplete;
  let nextStep: SetupStepId | null = null;
  if (!complete) {
    const steps = setupSteps(rt);
    nextStep = steps.find((s) => s.status === 'todo' && s.id !== 'done')?.id ?? 'done';
  }
  return { needsOwner, complete, nextStep, needsSetupCode: needsOwner && !isLoopbackAddress(ip) };
}

export function setupSummaryFor(rt: Runtime, request: FastifyRequest): SetupSummary {
  return setupSummary(rt, request.ip);
}

export function setupState(rt: Runtime, ip: string): SetupState {
  const approvers = listUsers(rt.store).filter((u) => u.active && u.role !== 'viewer');
  return {
    summary: setupSummary(rt, ip),
    steps: setupSteps(rt),
    company: companyView(rt),
    email: emailView(rt),
    claude: claudeView(rt),
    approvers,
    schedule: scheduleView(rt),
    contactsCount: count(rt, 'SELECT COUNT(*) AS n FROM contacts'),
    featuresCount: count(rt, 'SELECT COUNT(*) AS n FROM features'),
  };
}
