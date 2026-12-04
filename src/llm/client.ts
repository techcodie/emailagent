/**
 * The AI layer every pipeline step talks to: one JSON request in, one checked JSON reply out.
 * Steps never call a model directly; they go through `callJson`, which retries once on an
 * unreadable reply, records every attempt for the audit trail and enforces the run's budget.
 */
import type { z } from 'zod';
import type { Config } from '../config.js';
import type { Store } from '../db/store.js';
import type { Effort } from '../types.js';
import { log } from '../util/log.js';
import { AnthropicLlm } from './anthropic.js';

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type LlmStep = 'facts' | 'write' | 'qa' | 'triage' | 'discover';

export interface LlmJsonRequest<T> {
  step: LlmStep;
  model: string;
  system: string;
  user: string;
  /** Plain types only (object, string, number, boolean, array, enum, nullable). Lengths are checked in code. */
  schema: z.ZodType<T>;
  effort: Effort;
  maxTokens?: number;
}

export interface LlmJsonResponse<T> {
  data: T;
  usage: LlmUsage;
  /** The model that answered (can differ from the one asked for after a server-side fallback). */
  model: string;
}

export interface LlmClient {
  readonly name: string;
  json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>>;
}

export type LlmErrorKind = 'auth' | 'refusal' | 'max_tokens' | 'invalid_output' | 'rate_limit' | 'api' | 'network';

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  /** Tokens a failed call still used (a refusal, a cut-off or unreadable reply), when known. */
  readonly usage: LlmUsage | null;
  /** The model that answered, when known. */
  readonly model: string | null;

  constructor(
    kind: LlmErrorKind,
    message: string,
    opts: { usage?: LlmUsage | null; model?: string | null; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'LlmError';
    this.kind = kind;
    this.usage = opts.usage ?? null;
    this.model = opts.model ?? null;
  }
}

// ---------------------------------------------------------------------------
// Prices (USD per million tokens)
// ---------------------------------------------------------------------------

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Also the price for any model not in the table. */
const OPUS_5_5: Price = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

const PRICES: Readonly<Record<string, Price>> = {
  'claude-opus-5-5': OPUS_5_5,
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
};

/** Exact id first, then the longest known id the name starts with ("claude-opus-5-…"); otherwise Opus 5.5. */
function priceFor(model: string): Price {
  const id = model.trim().toLowerCase();
  const exact = PRICES[id];
  if (exact) return exact;
  const prefix = Object.keys(PRICES)
    .filter((known) => id.startsWith(known) && /^[-@\[]/.test(id.slice(known.length)))
    .sort((a, b) => b.length - a.length)[0];
  return (prefix ? PRICES[prefix] : undefined) ?? OPUS_5_5;
}

function tokenCount(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function costUsd(model: string, usage: LlmUsage): number {
  const p = priceFor(model);
  return (
    (tokenCount(usage.inputTokens) * p.input +
      tokenCount(usage.outputTokens) * p.output +
      tokenCount(usage.cacheReadTokens) * p.cacheRead +
      tokenCount(usage.cacheWriteTokens) * p.cacheWrite) /
    1_000_000
  );
}

// ---------------------------------------------------------------------------
// Budget for one run
// ---------------------------------------------------------------------------

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

/** Adds up a run's AI cost and stops the run once it passes the limit in rupees (plan section 8.2). */
export class RunBudget {
  private totalUsd = 0;

  constructor(
    readonly limitInr: number,
    readonly usdInr: number,
  ) {
    if (!Number.isFinite(limitInr) || limitInr <= 0) throw new RangeError('The run budget must be a positive number of rupees');
    if (!Number.isFinite(usdInr) || usdInr <= 0) throw new RangeError('The dollar-to-rupee rate must be a positive number');
  }

  add(costUsd: number): void {
    if (!Number.isFinite(costUsd) || costUsd < 0) throw new RangeError('A cost must be zero or a positive number of dollars');
    this.totalUsd += costUsd;
  }

  get spentUsd(): number {
    return this.totalUsd;
  }

  get spentInr(): number {
    return this.totalUsd * this.usdInr;
  }

  assertWithin(): void {
    if (this.spentInr > this.limitInr) {
      throw new BudgetExceededError(
        `This run's AI cost reached ₹${this.spentInr.toFixed(2)}, over the ₹${this.limitInr} limit. The run was stopped.`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// One step's call, with retry, audit record and budget
// ---------------------------------------------------------------------------

export interface StepContext {
  store: Store;
  runId: number | null;
  campaignId: number | null;
  budget: RunBudget;
}

const MAX_ATTEMPTS = 2;
const NO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

type Attempt<T> = { ok: true; res: LlmJsonResponse<T> } | { ok: false; error: unknown };

async function attempt<T>(llm: LlmClient, req: LlmJsonRequest<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, res: await llm.json(req) };
  } catch (error) {
    return { ok: false, error };
  }
}

function cleanUsage(usage: LlmUsage | null | undefined): LlmUsage {
  if (!usage) return NO_USAGE;
  return {
    inputTokens: tokenCount(usage.inputTokens),
    outputTokens: tokenCount(usage.outputTokens),
    cacheReadTokens: tokenCount(usage.cacheReadTokens),
    cacheWriteTokens: tokenCount(usage.cacheWriteTokens),
  };
}

function errorText(error: unknown): string {
  if (error instanceof LlmError) return `${error.kind}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

/** The user message is JSON; store it as an object so the audit trail is readable. */
function auditValue(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return text;
  }
}

interface Outcome {
  attempt: number;
  ok: boolean;
  model: string;
  usage: LlmUsage;
  output: unknown;
  error: string | null;
}

/** Records one attempt, adds its cost to the budget, then stops the run if the budget is spent. */
function settle<T>(ctx: StepContext, req: LlmJsonRequest<T>, o: Outcome): void {
  const cost = costUsd(o.model, o.usage);
  ctx.store.addLlmCall({
    runId: ctx.runId,
    campaignId: ctx.campaignId,
    step: req.step,
    model: o.model,
    inputTokens: o.usage.inputTokens,
    outputTokens: o.usage.outputTokens,
    cacheReadTokens: o.usage.cacheReadTokens,
    cacheWriteTokens: o.usage.cacheWriteTokens,
    costUsd: cost,
    ok: o.ok,
    error: o.error,
    input: { attempt: o.attempt, model: req.model, effort: req.effort, system: req.system, user: auditValue(req.user) },
    output: o.output,
  });
  ctx.budget.add(cost);
  log.info('ai call', {
    step: req.step,
    model: o.model,
    attempt: o.attempt,
    ok: o.ok,
    in: o.usage.inputTokens,
    out: o.usage.outputTokens,
    cacheRead: o.usage.cacheReadTokens,
    cacheWrite: o.usage.cacheWriteTokens,
    costUsd: Number(cost.toFixed(6)),
    runId: ctx.runId,
    campaignId: ctx.campaignId,
  });
  ctx.budget.assertWithin();
}

/**
 * Runs one AI step. An unreadable reply is retried once; every other failure is thrown at once
 * (the SDK has already retried network and rate-limit errors). Every attempt is recorded with its
 * tokens and cost, and the run stops with BudgetExceededError once its budget is spent.
 */
export async function callJson<T>(llm: LlmClient, req: LlmJsonRequest<T>, ctx: StepContext): Promise<T> {
  if (!req.system.trim() || !req.user.trim()) throw new Error(`The ${req.step} step needs a system prompt and a user message`);
  ctx.budget.assertWithin();
  for (let n = 1; ; n += 1) {
    const result = await attempt(llm, req);
    if (result.ok) {
      const { res } = result;
      settle(ctx, req, { attempt: n, ok: true, model: res.model || req.model, usage: cleanUsage(res.usage), output: res.data, error: null });
      return res.data;
    }
    const failure = result.error;
    const known = failure instanceof LlmError ? failure : null;
    settle(ctx, req, {
      attempt: n,
      ok: false,
      model: known?.model || req.model,
      usage: cleanUsage(known?.usage),
      // Stored as SQL NULL: a failed attempt has no output.
      output: undefined,
      error: errorText(failure),
    });
    if (known?.kind !== 'invalid_output' || n >= MAX_ATTEMPTS) throw failure;
    log.warn('ai reply could not be read; trying once more', { step: req.step, attempt: n });
  }
}

/** The configured AI client, or null when LLM_PROVIDER=offline (the template writer is used instead). */
export function createLlmClient(cfg: Config): LlmClient | null {
  if (cfg.llm.provider === 'offline') return null;
  // A key saved in the app wins; without one the SDK looks for its own credentials, as before.
  return new AnthropicLlm(undefined, cfg.llm.apiKey);
}
