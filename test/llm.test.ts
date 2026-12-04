import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Store } from '../src/db/store.js';
import {
  AnthropicLlm,
  AUTH_HELP,
  DEFAULT_MAX_TOKENS,
  FALLBACK_BETA,
  type ParsedReply,
  type ParseParams,
  type StructuredOutputClient,
} from '../src/llm/anthropic.js';
import {
  BudgetExceededError,
  callJson,
  costUsd,
  createLlmClient,
  LlmError,
  RunBudget,
  type LlmClient,
  type LlmJsonRequest,
  type LlmJsonResponse,
  type LlmUsage,
  type StepContext,
} from '../src/llm/client.js';
import { memoryStore, testConfig } from './helpers/config.js';

const Answer = z.object({ answer: z.string() });
type AnswerData = z.infer<typeof Answer>;

function request(overrides: Partial<LlmJsonRequest<AnswerData>> = {}): LlmJsonRequest<AnswerData> {
  return {
    step: 'facts',
    model: 'claude-opus-5-5',
    system: 'You answer questions.',
    user: JSON.stringify({ question: 'Is the sky blue?' }),
    schema: Answer,
    effort: 'high',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// A stand-in for the SDK client: records each request and answers from a script.
// ---------------------------------------------------------------------------

interface ScriptedReply extends Omit<ParsedReply, 'parsed_output'> {
  /** The text block the model returned; null for a reply without one. */
  text: string | null;
}

function reply(overrides: Partial<ScriptedReply> = {}): ScriptedReply {
  return {
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    stop_details: null,
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: null, cache_creation_input_tokens: null },
    text: JSON.stringify({ answer: 'yes' }),
    ...overrides,
  };
}

/** Like the SDK: the request's output format turns the reply text into `parsed_output`. */
function parseLikeSdk(params: ParseParams, text: string): unknown {
  const format: unknown = params.output_config?.format;
  if (format !== null && typeof format === 'object' && 'parse' in format && typeof format.parse === 'function') {
    const parse = format.parse as (content: string) => unknown;
    return parse(text);
  }
  return JSON.parse(text);
}

class FakeSdk implements StructuredOutputClient {
  readonly requests: ParseParams[] = [];
  private readonly script: Array<ScriptedReply | Error>;

  constructor(...script: Array<ScriptedReply | Error>) {
    this.script = script;
  }

  readonly beta = {
    messages: {
      parse: async (params: ParseParams): Promise<ParsedReply> => {
        this.requests.push(params);
        const next = this.script.shift();
        if (next === undefined) throw new Error('The fake SDK has no reply left');
        if (next instanceof Error) throw next;
        const { text, ...rest } = next;
        return { ...rest, parsed_output: text === null ? null : parseLikeSdk(params, text) };
      },
    },
  };
}

async function llmError(promise: Promise<unknown>): Promise<LlmError> {
  const err: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof LlmError)) throw new Error(`Expected an LlmError, got ${String(err)}`);
  return err;
}

const errorBody = (type: string, message: string): object => ({ type: 'error', error: { type, message } });

// ---------------------------------------------------------------------------
// A stand-in LlmClient for callJson
// ---------------------------------------------------------------------------

const USAGE: LlmUsage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };

type Outcome = { data: unknown; usage?: LlmUsage; model?: string } | Error;

class ScriptedLlm implements LlmClient {
  readonly name = 'scripted';
  readonly steps: string[] = [];
  private readonly script: Outcome[];

  constructor(...script: Outcome[]) {
    this.script = script;
  }

  async json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> {
    this.steps.push(req.step);
    const next = this.script.shift();
    if (next === undefined) throw new Error('The scripted client has no reply left');
    if (next instanceof Error) throw next;
    return { data: req.schema.parse(next.data), usage: next.usage ?? USAGE, model: next.model ?? req.model };
  }
}

function invalid(): LlmError {
  return new LlmError('invalid_output', 'The reply was not valid JSON (facts step).', { usage: USAGE, model: 'claude-opus-5-5' });
}

interface CallRow {
  run_id: number | null;
  step: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  ok: number;
  error: string | null;
  input_json: string | null;
  output_json: string | null;
}

function rows(store: Store): CallRow[] {
  return store.db.prepare('SELECT * FROM llm_calls ORDER BY id').all() as CallRow[];
}

function context(budget = new RunBudget(150, 93)): StepContext & { runId: number } {
  const store = memoryStore();
  return { store, runId: store.startRun('manual'), campaignId: null, budget };
}

// ---------------------------------------------------------------------------

describe('costUsd', () => {
  const million = (part: Partial<LlmUsage>): LlmUsage => ({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ...part,
  });

  it('uses the price table, per million tokens', () => {
    expect(costUsd('claude-opus-5-5', million({ inputTokens: 1_000_000 }))).toBeCloseTo(4, 10);
    expect(costUsd('claude-opus-5-5', million({ outputTokens: 1_000_000 }))).toBeCloseTo(20, 10);
    expect(costUsd('claude-opus-5-5', million({ cacheReadTokens: 1_000_000 }))).toBeCloseTo(0.2, 10);
    expect(costUsd('claude-opus-5-5', million({ cacheWriteTokens: 1_000_000 }))).toBeCloseTo(5, 10);
    expect(costUsd('claude-sonnet-5-5', million({ cacheReadTokens: 1_000_000 }))).toBeCloseTo(0.1, 10);
    expect(costUsd('claude-haiku-5-5', million({ inputTokens: 1_000_000, outputTokens: 1_000_000 }))).toBeCloseTo(0.6, 10);
    expect(costUsd('claude-fable-5-2', million({ outputTokens: 1_000_000 }))).toBeCloseTo(40, 10);
    expect(costUsd('claude-opus-5', million({ inputTokens: 1_000_000 }))).toBeCloseTo(5, 10);
    expect(costUsd('claude-sonnet-5', million({ cacheReadTokens: 1_000_000 }))).toBeCloseTo(0.2, 10);
  });

  it('adds all four kinds of tokens', () => {
    const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 100 };
    expect(costUsd('claude-opus-5-5', usage)).toBeCloseTo((1000 * 4 + 500 * 20 + 2000 * 0.2 + 100 * 5) / 1_000_000, 12);
  });

  it('prices dated ids like their model and unknown models like Opus 5.5', () => {
    const usage = million({ inputTokens: 1_000_000 });
    expect(costUsd('claude-opus-5-5-20261001', usage)).toBeCloseTo(4, 10);
    expect(costUsd('claude-opus-5-20260301', usage)).toBeCloseTo(5, 10);
    expect(costUsd('some-future-model', usage)).toBeCloseTo(4, 10);
  });

  it('ignores negative or impossible token counts', () => {
    expect(costUsd('claude-opus-5-5', million({ inputTokens: -5, outputTokens: Number.NaN }))).toBe(0);
  });
});

describe('RunBudget', () => {
  it('adds costs in dollars and compares rupees with the limit', () => {
    const budget = new RunBudget(150, 93);
    budget.add(1);
    expect(budget.spentInr).toBeCloseTo(93, 10);
    expect(() => budget.assertWithin()).not.toThrow();
    budget.add(0.7);
    expect(budget.spentInr).toBeCloseTo(158.1, 10);
    expect(() => budget.assertWithin()).toThrow(BudgetExceededError);
  });

  it('rejects bad numbers', () => {
    const budget = new RunBudget(150, 93);
    expect(() => budget.add(-1)).toThrow(RangeError);
    expect(() => budget.add(Number.NaN)).toThrow(RangeError);
    expect(() => new RunBudget(0, 93)).toThrow(RangeError);
    expect(() => new RunBudget(150, 0)).toThrow(RangeError);
  });
});

describe('AnthropicLlm', () => {
  it('asks for structured output with server-side fallbacks, the effort and a cached system prompt', async () => {
    const sdk = new FakeSdk(reply());
    const res = await new AnthropicLlm(sdk).json(request());
    expect(res.data).toEqual({ answer: 'yes' });

    expect(sdk.requests).toHaveLength(1);
    const params = sdk.requests[0];
    expect(params?.model).toBe('claude-opus-5-5');
    expect(params?.max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(params?.betas).toEqual([FALLBACK_BETA]);
    expect(params?.fallbacks).toBe('default');
    expect(params?.output_config?.effort).toBe('high');
    expect(params?.output_config?.format?.type).toBe('json_schema');
    expect(params?.output_config?.format?.schema).toMatchObject({ type: 'object', properties: { answer: { type: 'string' } } });
    expect(params?.system).toEqual([{ type: 'text', text: 'You answer questions.', cache_control: { type: 'ephemeral' } }]);
    expect(params?.messages).toEqual([{ role: 'user', content: JSON.stringify({ question: 'Is the sky blue?' }) }]);
  });

  it('never sends thinking or sampling settings', async () => {
    const sdk = new FakeSdk(reply());
    await new AnthropicLlm(sdk).json(request());
    for (const key of ['thinking', 'temperature', 'top_p', 'top_k']) expect(sdk.requests[0]).not.toHaveProperty(key);
  });

  it('passes a smaller token limit through and rejects a bad one without calling the API', async () => {
    const sdk = new FakeSdk(reply());
    await new AnthropicLlm(sdk).json(request({ maxTokens: 4000 }));
    expect(sdk.requests[0]?.max_tokens).toBe(4000);
    await expect(new AnthropicLlm(sdk).json(request({ maxTokens: 0 }))).rejects.toThrow(RangeError);
    expect(sdk.requests).toHaveLength(1);
  });

  it('reads usage (cache fields may be null) and the model that answered', async () => {
    const sdk = new FakeSdk(
      reply({
        model: 'claude-sonnet-5-5',
        usage: { input_tokens: 1500, output_tokens: 250, cache_read_input_tokens: 4000, cache_creation_input_tokens: null },
      }),
    );
    const res = await new AnthropicLlm(sdk).json(request());
    expect(res.usage).toEqual({ inputTokens: 1500, outputTokens: 250, cacheReadTokens: 4000, cacheWriteTokens: 0 });
    expect(res.model).toBe('claude-sonnet-5-5');
  });

  it('turns a refusal into an LlmError with its category, before looking at the output', async () => {
    const sdk = new FakeSdk(reply({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, text: null }));
    const err = await llmError(new AnthropicLlm(sdk).json(request()));
    expect(err.kind).toBe('refusal');
    expect(err.message).toContain('cyber');
    expect(err.usage?.inputTokens).toBe(1200);
    expect(err.model).toBe('claude-opus-5-5');
  });

  it('turns a cut-off reply into max_tokens, even when part of the JSON came back', async () => {
    const sdk = new FakeSdk(reply({ stop_reason: 'max_tokens', text: '{"answer": "ye' }));
    const err = await llmError(new AnthropicLlm(sdk).json(request()));
    expect(err.kind).toBe('max_tokens');
  });

  it('treats missing, unreadable or wrongly shaped output as invalid_output', async () => {
    const sdk = new FakeSdk(reply({ text: null }), reply({ text: 'Sure! Here is the answer.' }), reply({ text: '{"answer": 42}' }));
    const llm = new AnthropicLlm(sdk);
    const missing = await llmError(llm.json(request()));
    const unreadable = await llmError(llm.json(request()));
    const shape = await llmError(llm.json(request()));
    expect([missing.kind, unreadable.kind, shape.kind]).toEqual(['invalid_output', 'invalid_output', 'invalid_output']);
    expect(unreadable.message).toContain('not valid JSON');
    expect(shape.message).toContain('answer');
  });

  it('maps SDK errors, most specific first', async () => {
    const headers = new Headers();
    const cases: Array<[Error, string]> = [
      [new Anthropic.AuthenticationError(401, errorBody('authentication_error', 'invalid x-api-key'), undefined, headers), 'auth'],
      [new Anthropic.PermissionDeniedError(403, errorBody('permission_error', 'not allowed'), undefined, headers), 'auth'],
      [new Anthropic.CredentialsError('No credentials found'), 'auth'],
      [new Anthropic.RateLimitError(429, errorBody('rate_limit_error', 'slow down'), undefined, headers), 'rate_limit'],
      [new Anthropic.APIConnectionTimeoutError(), 'network'],
      [new Anthropic.APIConnectionError({ message: 'Connection error.' }), 'network'],
      [new Anthropic.InternalServerError(500, errorBody('api_error', 'Internal server error'), undefined, headers), 'api'],
      [new Error('something odd'), 'api'],
    ];
    for (const [thrown, kind] of cases) {
      const err = await llmError(new AnthropicLlm(new FakeSdk(thrown)).json(request()));
      expect(err.kind, thrown.constructor.name).toBe(kind);
      expect(err.cause).toBe(thrown);
    }
  });

  it('explains how to sign in when the credentials do not work', async () => {
    const thrown = new Anthropic.AuthenticationError(401, errorBody('authentication_error', 'invalid x-api-key'), undefined, new Headers());
    const err = await llmError(new AnthropicLlm(new FakeSdk(thrown)).json(request()));
    expect(err.message).toBe(AUTH_HELP);
    expect(err.message).toContain('ant auth login');
    expect(err.message).toContain('ANTHROPIC_API_KEY');
  });
});

describe('callJson', () => {
  it('records each call with tokens, cost and the request for the audit trail', async () => {
    const ctx = context();
    const llm = new ScriptedLlm({ data: { answer: 'yes' }, usage: { ...USAGE, cacheReadTokens: 3000 } });
    await expect(callJson(llm, request(), ctx)).resolves.toEqual({ answer: 'yes' });

    const [row, ...more] = rows(ctx.store);
    expect(more).toHaveLength(0);
    expect(row).toMatchObject({
      run_id: ctx.runId,
      step: 'facts',
      model: 'claude-opus-5-5',
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 3000,
      cache_write_tokens: 0,
      ok: 1,
      error: null,
    });
    const expected = costUsd('claude-opus-5-5', { ...USAGE, cacheReadTokens: 3000 });
    expect(row?.cost_usd).toBeCloseTo(expected, 12);
    expect(ctx.store.runCostUsd(ctx.runId)).toBeCloseTo(expected, 12);
    expect(ctx.budget.spentUsd).toBeCloseTo(expected, 12);

    const input: unknown = JSON.parse(row?.input_json ?? 'null');
    expect(input).toMatchObject({ attempt: 1, model: 'claude-opus-5-5', effort: 'high', system: 'You answer questions.' });
    expect(input).toMatchObject({ user: { question: 'Is the sky blue?' } });
    expect(JSON.parse(row?.output_json ?? 'null')).toEqual({ answer: 'yes' });
  });

  it('records the model that answered and prices the call with it', async () => {
    const ctx = context();
    await callJson(new ScriptedLlm({ data: { answer: 'yes' }, model: 'claude-sonnet-5-5' }), request(), ctx);
    const [row] = rows(ctx.store);
    expect(row?.model).toBe('claude-sonnet-5-5');
    expect(row?.cost_usd).toBeCloseTo(costUsd('claude-sonnet-5-5', USAGE), 12);
  });

  it('retries once when the reply cannot be read, and records both attempts', async () => {
    const ctx = context();
    const llm = new ScriptedLlm(invalid(), { data: { answer: 'yes' } });
    await expect(callJson(llm, request(), ctx)).resolves.toEqual({ answer: 'yes' });
    expect(llm.steps).toEqual(['facts', 'facts']);
    const [first, second] = rows(ctx.store);
    expect(first).toMatchObject({ ok: 0, input_tokens: 1000, output_json: null });
    expect(first?.error).toMatch(/^invalid_output: /);
    expect(first?.cost_usd).toBeGreaterThan(0);
    expect(second).toMatchObject({ ok: 1, error: null });
    expect(JSON.parse(second?.input_json ?? 'null')).toMatchObject({ attempt: 2 });
  });

  it('gives up after a second unreadable reply', async () => {
    const ctx = context();
    const llm = new ScriptedLlm(invalid(), invalid(), { data: { answer: 'never asked' } });
    const err = await llmError(callJson(llm, request(), ctx));
    expect(err.kind).toBe('invalid_output');
    expect(llm.steps).toHaveLength(2);
    expect(rows(ctx.store).map((r) => r.ok)).toEqual([0, 0]);
  });

  it('retries an empty parsed_output from the API once, then fails', async () => {
    const ctx = context();
    const sdk = new FakeSdk(reply({ text: null }), reply({ text: null }));
    const err = await llmError(callJson(new AnthropicLlm(sdk), request(), ctx));
    expect(err.kind).toBe('invalid_output');
    expect(sdk.requests).toHaveLength(2);
    const recorded = rows(ctx.store);
    expect(recorded).toHaveLength(2);
    expect(recorded.every((r) => r.ok === 0 && r.input_tokens === 1200)).toBe(true);
  });

  it('uses the second answer when the first was not JSON', async () => {
    const ctx = context();
    const sdk = new FakeSdk(reply({ text: 'I think the answer is yes.' }), reply());
    await expect(callJson(new AnthropicLlm(sdk), request(), ctx)).resolves.toEqual({ answer: 'yes' });
    expect(sdk.requests).toHaveLength(2);
  });

  it('does not retry a refusal, a cut-off or a sign-in problem', async () => {
    const thrown = [
      new LlmError('refusal', 'declined', { usage: USAGE, model: 'claude-opus-5-5' }),
      new LlmError('max_tokens', 'cut off'),
      new LlmError('auth', AUTH_HELP),
    ];
    for (const error of thrown) {
      const ctx = context();
      const llm = new ScriptedLlm(error, { data: { answer: 'never asked' } });
      const err = await llmError(callJson(llm, request(), ctx));
      expect(err.kind).toBe(error.kind);
      expect(llm.steps).toHaveLength(1);
      expect(rows(ctx.store)).toHaveLength(1);
    }
  });

  it('records a sign-in failure through the real client mapping', async () => {
    const ctx = context();
    const thrown = new Anthropic.AuthenticationError(401, errorBody('authentication_error', 'invalid x-api-key'), undefined, new Headers());
    const err = await llmError(callJson(new AnthropicLlm(new FakeSdk(thrown)), request(), ctx));
    expect(err.kind).toBe('auth');
    const [row] = rows(ctx.store);
    expect(row).toMatchObject({ ok: 0, input_tokens: 0, cost_usd: 0 });
    expect(row?.error).toBe(`auth: ${AUTH_HELP}`);
  });

  it('stops the run with BudgetExceededError once a call takes it over the limit', async () => {
    const ctx = context(new RunBudget(1, 93));
    const expensive = { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    await expect(callJson(new ScriptedLlm({ data: { answer: 'yes' }, usage: expensive }), request(), ctx)).rejects.toThrow(
      BudgetExceededError,
    );
    expect(rows(ctx.store)).toHaveLength(1);
    expect(ctx.budget.spentInr).toBeCloseTo(20 * 93, 6);
  });

  it('does not call the model when the budget is already spent', async () => {
    const ctx = context();
    ctx.budget.add(10);
    const llm = new ScriptedLlm({ data: { answer: 'yes' } });
    await expect(callJson(llm, request(), ctx)).rejects.toThrow(BudgetExceededError);
    expect(llm.steps).toHaveLength(0);
    expect(rows(ctx.store)).toHaveLength(0);
  });

  it('refuses an empty system prompt or user message', async () => {
    const ctx = context();
    const llm = new ScriptedLlm({ data: { answer: 'yes' } });
    await expect(callJson(llm, request({ system: '  ' }), ctx)).rejects.toThrow(/system prompt/);
    await expect(callJson(llm, request({ user: '' }), ctx)).rejects.toThrow(/user message/);
    expect(llm.steps).toHaveLength(0);
  });

  it('works without a run id', async () => {
    const store = memoryStore();
    const ctx: StepContext = { store, runId: null, campaignId: null, budget: new RunBudget(150, 93) };
    await callJson(new ScriptedLlm({ data: { answer: 'yes' } }), request(), ctx);
    expect(rows(store)[0]?.run_id).toBeNull();
  });
});

describe('createLlmClient', () => {
  it('is null offline and the Anthropic client otherwise', () => {
    expect(createLlmClient(testConfig())).toBeNull();
    const llm = createLlmClient(testConfig({ LLM_PROVIDER: 'anthropic' }));
    expect(llm).toBeInstanceOf(AnthropicLlm);
    expect(llm?.name).toBe('anthropic');
  });
});
