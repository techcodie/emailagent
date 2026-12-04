/**
 * Claude through the official SDK, with structured JSON output.
 * Thinking is not configured (Opus 5.5 always thinks adaptively) and no sampling settings are
 * sent. Refusals fall back server-side to the model Anthropic recommends for that category.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { log } from '../util/log.js';
import { LlmError, type LlmClient, type LlmJsonRequest, type LlmJsonResponse, type LlmUsage } from './client.js';

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const DEFAULT_MAX_TOKENS = 16000;
export const AUTH_HELP = 'No working Anthropic credentials. Run `ant auth login` once, or set ANTHROPIC_API_KEY.';

/** The request body `beta.messages.parse` accepts. */
export type ParseParams = Parameters<Anthropic['beta']['messages']['parse']>[0];

/** The parts of a parsed reply this module reads. */
export interface ParsedReply {
  model: string;
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  usage: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  };
  parsed_output?: unknown;
}

/** The one SDK method this module uses, so tests can inject a fake client. */
export interface StructuredOutputClient {
  beta: { messages: { parse(params: ParseParams): PromiseLike<ParsedReply> } };
}

type OutputFormat = ReturnType<typeof betaZodOutputFormat>;

/** SDK warnings go through our logger (stderr, JSON), never to stdout. Extra arguments are dropped. */
const sdkLogger = {
  error: (message: string): void => log.error(`anthropic sdk: ${message}`),
  warn: (message: string): void => log.warn(`anthropic sdk: ${message}`),
  info: (message: string): void => log.info(`anthropic sdk: ${message}`),
  debug: (message: string): void => log.debug(`anthropic sdk: ${message}`),
};

export class AnthropicLlm implements LlmClient {
  readonly name = 'anthropic';
  private readonly client: StructuredOutputClient;

  /**
   * Without an injected client, credentials come from `apiKey` (saved in the app) when given,
   * else from ANTHROPIC_API_KEY or an `ant auth login` profile.
   */
  constructor(client?: StructuredOutputClient, apiKey?: string | null) {
    this.client = client ?? new Anthropic(apiKey ? { apiKey, logger: sdkLogger } : { logger: sdkLogger });
  }

  async json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> {
    if (req.maxTokens !== undefined && (!Number.isInteger(req.maxTokens) || req.maxTokens < 1)) {
      throw new RangeError('maxTokens must be a positive whole number');
    }
    const output = readableFormat(req.schema);
    const params = buildParams(req, output.format);
    let reply: ParsedReply;
    try {
      reply = await this.client.beta.messages.parse(params);
    } catch (err) {
      throw toLlmError(err, req.step);
    }
    return readReply(reply, req, output.problem());
  }
}

/**
 * The SDK's Zod output format (same JSON schema on the wire), except that a reply which is not
 * JSON gives `parsed_output: null` instead of an exception. So the stop reason (refusal, cut-off)
 * is checked first, and the schema check happens once, in `readReply`.
 */
function readableFormat(schema: z.ZodType<unknown>): { format: OutputFormat; problem: () => string | null } {
  const sdkFormat = betaZodOutputFormat(schema);
  let problem: string | null = null;
  const parse = (text: string): unknown => {
    try {
      const value: unknown = JSON.parse(text);
      return value;
    } catch {
      problem = 'The reply was not valid JSON';
      return null;
    }
  };
  return { format: { type: sdkFormat.type, schema: sdkFormat.schema, parse }, problem: () => problem };
}

function buildParams<T>(req: LlmJsonRequest<T>, format: OutputFormat): ParseParams {
  return {
    model: req.model,
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    betas: [FALLBACK_BETA],
    fallbacks: 'default',
    output_config: { effort: req.effort, format },
    system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: req.user }],
  };
}

function tokens(n: number | null | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

function usageOf(reply: ParsedReply): LlmUsage {
  const u = reply.usage;
  return {
    inputTokens: tokens(u?.input_tokens),
    outputTokens: tokens(u?.output_tokens),
    cacheReadTokens: tokens(u?.cache_read_input_tokens),
    cacheWriteTokens: tokens(u?.cache_creation_input_tokens),
  };
}

/** Checks the stop reason before the content, then validates the JSON against the step's schema. */
function readReply<T>(reply: ParsedReply, req: LlmJsonRequest<T>, parseProblem: string | null): LlmJsonResponse<T> {
  const usage = usageOf(reply);
  const model = typeof reply.model === 'string' && reply.model ? reply.model : req.model;
  const spent = { usage, model };
  if (reply.stop_reason === 'refusal') {
    const category = reply.stop_details?.category;
    throw new LlmError('refusal', `The model declined the ${req.step} step${category ? ` (category: ${category})` : ''}.`, spent);
  }
  if (reply.stop_reason === 'max_tokens') {
    const limit = req.maxTokens ?? DEFAULT_MAX_TOKENS;
    throw new LlmError('max_tokens', `The ${req.step} reply was cut off at the ${limit}-token limit.`, spent);
  }
  if (reply.stop_reason === 'model_context_window_exceeded') {
    // Also a cut-off: asking again with the same input cannot help.
    throw new LlmError('max_tokens', `The ${req.step} request and reply did not fit in the model's context window.`, spent);
  }
  if (reply.parsed_output === null || reply.parsed_output === undefined) {
    throw new LlmError('invalid_output', `${parseProblem ?? 'The reply had no JSON output'} (${req.step} step).`, spent);
  }
  const checked = req.schema.safeParse(reply.parsed_output);
  if (!checked.success) {
    const where = checked.error.issues
      .slice(0, 5)
      .map((issue) => issue.path.map(String).join('.') || '(top level)')
      .join(', ');
    throw new LlmError('invalid_output', `The ${req.step} reply did not have the expected fields (${where}).`, spent);
  }
  log.debug('ai reply read', { step: req.step, model, stop: reply.stop_reason });
  return { data: checked.data, usage, model };
}

/** SDK errors, most specific first. The SDK has already retried what retrying can help. */
function toLlmError(err: unknown, step: string): LlmError {
  if (err instanceof LlmError) return err;
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError ||
    err instanceof Anthropic.CredentialsError
  ) {
    return new LlmError('auth', AUTH_HELP, { cause: err });
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new LlmError('rate_limit', `The Anthropic API rate limit was reached during the ${step} step. Try again later.`, {
      cause: err,
    });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new LlmError('network', `Could not reach the Anthropic API during the ${step} step: ${err.message}`, { cause: err });
  }
  if (err instanceof Anthropic.APIError) {
    const status = err.status === undefined ? '' : ` ${err.status}`;
    return new LlmError('api', `Anthropic API error${status} during the ${step} step: ${err.apiMessage ?? err.message}`, {
      cause: err,
    });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new LlmError('api', `The ${step} step failed: ${message}`, { cause: err });
}
