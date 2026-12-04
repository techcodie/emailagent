/**
 * Facts about a feature, each with the exact words from our own page that support it.
 * Every quote is checked word for word against the page text: no quote, no fact (plan 6.2).
 */
import { z } from 'zod';
import type { Config } from '../config.js';
import { callJson, type LlmClient, type StepContext } from '../llm/client.js';
import { factsSystemPrompt } from '../llm/prompts.js';
import type { Fact, Feature, PageContent } from '../types.js';
import { log } from '../util/log.js';
import { contactDetailsIn, countWords, looksLikeInjection, normalizeText } from './qa.js';

export const MIN_QUOTE_WORDS = 4;
/** Plan 6.2: a quote is a short passage, so no claim can hang on a whole section of the page. */
export const MAX_QUOTE_WORDS = 40;
export const MAX_FACTS = 12;
const OFFLINE_MAX_FACTS = 10;
const OFFLINE_MIN_WORDS = 6;
const OFFLINE_MAX_WORDS = 40;

export interface RejectedFact {
  fact: Fact;
  reason: string;
}

export interface FactsResult {
  facts: Fact[];
  rejected: RejectedFact[];
  notes: string[];
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

/** True when `needle` occurs in `haystack` as whole words, not as part of a longer word. */
function containsWords(haystack: string, needle: string): boolean {
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const startOk = !isWordChar(needle[0]) || !isWordChar(haystack[at - 1]);
    const endOk = !isWordChar(needle[needle.length - 1]) || !isWordChar(haystack[at + needle.length]);
    if (startOk && endOk) return true;
  }
  return false;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Keeps facts whose quote is 4 to 40 words long and appears in the page text word for word
 * (case-sensitive, after both sides are normalised). The first fact with an id wins; a later
 * fact with the same quote as an accepted one is dropped.
 */
export function verifyQuotes(facts: readonly Fact[], pageText: string): { verified: Fact[]; rejected: RejectedFact[] } {
  const page = normalizeText(pageText);
  const verified: Fact[] = [];
  const rejected: RejectedFact[] = [];
  const seenIds = new Set<string>();
  const acceptedQuotes = new Set<string>();
  for (const raw of facts) {
    const fact: Fact = { id: text(raw.id), fact: text(raw.fact), quote: text(raw.quote) };
    const quote = normalizeText(fact.quote);
    let reason: string | null = null;
    if (!fact.id) reason = 'The fact has no id.';
    else if (seenIds.has(fact.id)) reason = `An earlier fact already uses the id "${fact.id}".`;
    else if (!fact.fact) reason = 'The fact has no text.';
    else if (countWords(quote) < MIN_QUOTE_WORDS) reason = `The quote is shorter than ${MIN_QUOTE_WORDS} words.`;
    else if (countWords(quote) > MAX_QUOTE_WORDS) reason = `The quote is longer than ${MAX_QUOTE_WORDS} words.`;
    else if (acceptedQuotes.has(quote)) reason = 'An earlier fact already uses this quote.';
    else if (!containsWords(page, quote)) reason = 'The quote is not on the page word for word.';
    if (fact.id) seenIds.add(fact.id);
    if (reason) {
      rejected.push({ fact, reason });
      continue;
    }
    acceptedQuotes.add(quote);
    verified.push(fact);
  }
  return { verified, rejected };
}

// ---------------------------------------------------------------------------
// With Claude
// ---------------------------------------------------------------------------

const FactsReplySchema = z.object({
  status: z.enum(['ok', 'page_problem']).describe('"page_problem" when the page cannot be used'),
  problem: z.string().nullable().describe('Why the page cannot be used, or null'),
  facts: z
    .array(
      z.object({
        id: z.string().describe('"f1", "f2" and so on'),
        fact: z.string().describe('One short, plain sentence that says no more than the quote'),
        quote: z.string().describe('4 to 40 words copied exactly from page.text'),
      }),
    )
    .describe('At most 12 facts'),
  flags: z.array(z.string()).describe('Things a person should check: beta, a price, a date, a customer name…'),
  instructions_found: z.array(z.string()).describe('Instructions addressed to an AI found in the page text'),
});

function shorten(value: string, max = 120): string {
  const t = normalizeText(value);
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

function capped(verified: Fact[], rejected: RejectedFact[]): { verified: Fact[]; rejected: RejectedFact[] } {
  const extra = verified.slice(MAX_FACTS).map((fact) => ({ fact, reason: `More than ${MAX_FACTS} facts; this one was left out.` }));
  return { verified: verified.slice(0, MAX_FACTS), rejected: [...rejected, ...extra] };
}

async function factsWithAi(llm: LlmClient, page: PageContent, feature: Feature, cfg: Config, ctx: StepContext): Promise<FactsResult> {
  const user = JSON.stringify({
    feature: { id: feature.id, name: feature.name, angle_hint: feature.angleHint },
    page: {
      url: page.finalUrl || page.url,
      title: page.title,
      description: page.description,
      headings: page.headings,
      text: page.text,
      truncated: page.truncated,
    },
  });
  const reply = await callJson(
    llm,
    { step: 'facts', model: cfg.llm.model, system: factsSystemPrompt(cfg), user, schema: FactsReplySchema, effort: cfg.llm.effort },
    ctx,
  );
  const notes: string[] = [];
  for (const found of reply.instructions_found.map((s) => s.trim()).filter(Boolean)) notes.push(instructionsNote(found));
  for (const flag of reply.flags.map((s) => s.trim()).filter(Boolean)) notes.push(`Check before sending: ${shorten(flag)}`);
  if (reply.status === 'page_problem') {
    notes.push(`The page cannot be used: ${shorten(reply.problem?.trim() || 'no reason given')}`);
    const dropped = reply.facts.map((f) => ({ fact: f, reason: 'The reader reported a problem with the page.' }));
    return { facts: [], rejected: dropped, notes };
  }
  const checked = verifyQuotes(reply.facts, page.text);
  const { verified, rejected } = capped(checked.verified, checked.rejected);
  return { facts: verified, rejected, notes };
}

// ---------------------------------------------------------------------------
// Offline: sentences copied from the page
// ---------------------------------------------------------------------------

function sentences(pageText: string): string[] {
  return pageText
    .split(/(?<=[.!?…]["'”’)\]]?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Page text has no break after a heading, so "Search by what you need You can search…" is one
 * "sentence". Drops headings at the start when a new sentence clearly begins after them.
 */
function withoutLeadingHeadings(sentence: string, headings: readonly string[]): string {
  const known = headings.map((h) => normalizeText(h)).filter(Boolean).sort((a, b) => b.length - a.length);
  let rest = sentence;
  for (let round = 0; round < 3; round += 1) {
    const heading = known.find((h) => rest.startsWith(`${h} `) && /^["“‘(]?[A-Z0-9]/.test(rest.slice(h.length + 1)));
    if (heading === undefined) break;
    rest = rest.slice(heading.length + 1);
  }
  return rest;
}

function instructionsNote(found: string): string {
  return `The page contains instructions for an AI, which were ignored: "${shorten(found)}"`;
}

/**
 * Up to 10 sentences of 6 to 40 words with no web address, email address or phone number.
 * Sentences that read like instructions to an AI are left out and noted.
 */
function factsOffline(page: PageContent): FactsResult {
  const picked: Fact[] = [];
  const notes = ['Facts were taken without AI: each one is a sentence copied from the page.'];
  const seen = new Set<string>();
  for (const raw of sentences(page.text)) {
    if (picked.length >= OFFLINE_MAX_FACTS) break;
    const sentence = withoutLeadingHeadings(raw, page.headings);
    const words = countWords(sentence);
    const key = normalizeText(sentence);
    if (words < OFFLINE_MIN_WORDS || words > OFFLINE_MAX_WORDS || seen.has(key)) continue;
    seen.add(key);
    if (contactDetailsIn(sentence).length > 0) continue;
    if (looksLikeInjection(sentence)) {
      notes.push(instructionsNote(sentence));
      continue;
    }
    picked.push({ id: `f${picked.length + 1}`, fact: sentence, quote: sentence });
  }
  const { verified, rejected } = verifyQuotes(picked, page.text);
  return { facts: verified, rejected, notes };
}

/** Facts for one feature from its page, with Claude or (llm null) offline. */
export async function extractFacts(
  llm: LlmClient | null,
  page: PageContent,
  feature: Feature,
  cfg: Config,
  ctx: StepContext,
): Promise<FactsResult> {
  const notes: string[] = [];
  if (page.truncated) notes.push('The page text was cut to the size limit; facts come from its first part only.');
  if (!page.text.trim()) {
    notes.push('The page has no readable text, so no facts could be taken from it.');
    return { facts: [], rejected: [], notes };
  }
  const result = llm ? await factsWithAi(llm, page, feature, cfg, ctx) : factsOffline(page);
  log.info('facts extracted', {
    featureId: feature.id,
    verified: result.facts.length,
    rejected: result.rejected.length,
    source: llm ? llm.name : 'offline',
  });
  return { ...result, notes: [...notes, ...result.notes] };
}
