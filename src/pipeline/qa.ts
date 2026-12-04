/**
 * Checks an email before a person sees it: code checks (each issue has a stable code), an AI
 * review, and the combined verdict. Also holds the text helpers the facts and writer steps share.
 */
import { z } from 'zod';
import type { Config, SegmentDef } from '../config.js';
import { callJson, type LlmClient, type StepContext } from '../llm/client.js';
import { CLAIM_WORDS, FREE_WORD, HYPE_WORDS, SUSTAINABILITY_WORDS, qaSystemPrompt } from '../llm/prompts.js';
import type {
  AiReview,
  ClaimLink,
  EmailContent,
  Fact,
  Feature,
  FeatureImage,
  QaIssue,
  QaLevel,
  QaResult,
  RenderedEmail,
} from '../types.js';
import { urlAllowed } from '../util/urls.js';

// ---------------------------------------------------------------------------
// Text helpers (shared with facts.ts and write.ts)
// ---------------------------------------------------------------------------

/**
 * NFKC; curly quotes to straight; dashes to "-"; non-breaking spaces to spaces; soft hyphens and
 * zero-width characters removed; whitespace collapsed; trimmed.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[‘’‚‛′‵]/g, "'")
    .replace(/[“”„‟″‶]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Words are runs between spaces that contain a letter or a digit. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Length in characters as people count them (code points). */
export function charLength(text: string): number {
  return Array.from(text).length;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A whole word or phrase in any case ("first" does not match "firsthand" or "first_name").
 * Spaces and hyphens inside it may vary ("risk free", "risk-free").
 */
export function termRegExp(term: string): RegExp {
  const body = term.trim().split(/[\s-]+/).map(escapeRegExp).join('[\\s-]*');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'iu');
}

const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
const EMAIL_RE_ALL = new RegExp(EMAIL_RE.source, 'gu');
const URL_RES: readonly RegExp[] = [
  /\b(?:https?|ftp):\/\//i,
  /(?<![\p{L}\p{N}])www\.[\p{L}\p{N}-]/iu,
  // A bare domain such as "example.com" or "shop.example.co.in".
  /(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|in|co|io|ai|app|dev|info|biz|me|us|uk|store|shop|online|site|xyz|tech|ly)(?![\p{L}\p{N}-])/iu,
];
const PHONE_CANDIDATE = /\+?\(?\d[\d\s().-]{6,}\d/g;

function hasPhoneNumber(text: string): boolean {
  for (const match of text.matchAll(PHONE_CANDIDATE)) {
    const digits = match[0].replace(/\D/g, '').length;
    if (digits >= 9 && digits <= 15) return true;
  }
  return false;
}

export type ContactKind = 'url' | 'email' | 'phone';

/** Which kinds of web address, email address or phone number a text contains. */
export function contactDetailsIn(text: string): ContactKind[] {
  const t = normalizeText(text);
  const found: ContactKind[] = [];
  if (EMAIL_RE.test(t)) found.push('email');
  const rest = t.replace(EMAIL_RE_ALL, ' ');
  if (URL_RES.some((re) => re.test(rest))) found.push('url');
  if (hasPhoneNumber(rest)) found.push('phone');
  return found;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  shy: '­',
  zwnj: '‌',
  zwj: '‍',
  copy: '©',
  reg: '®',
  middot: '·',
  bull: '•',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,30});/g, (whole, name: string) => {
    if (name.startsWith('#')) {
      const hex = name[1] === 'x' || name[1] === 'X';
      const code = hex ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** What a reader sees in an HTML email: no comments (including Outlook's conditional ones), head, styles or tags. */
export function htmlToVisibleText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return normalizeText(decodeEntities(stripped));
}

/** Lower case, letters and digits only: for matching text whose punctuation or line breaks may differ. */
function looseText(text: string): string {
  return normalizeText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Owned or licensed, not made by AI, and people only with a signed release (plan 6.4). */
export function isEligibleImage(image: FeatureImage): boolean {
  return (image.license === 'owned' || image.license === 'licensed') && !image.aiMade && (!image.showsPeople || image.peopleRelease);
}

// ---------------------------------------------------------------------------
// Code checks
// ---------------------------------------------------------------------------

/** Stable issue codes. Code checks never use any other. */
export type QaCode =
  | 'paragraphs'
  | 'word_count'
  | 'subject_empty'
  | 'subject_too_long'
  | 'subject_exclamation'
  | 'subject_shouting'
  | 'preheader_empty'
  | 'preheader_length'
  | 'url_in_text'
  | 'email_in_text'
  | 'phone_in_text'
  | 'hype_word'
  | 'claim_word'
  | 'sustainability_word'
  | 'shouting'
  | 'claims_empty'
  | 'claim_unknown_fact'
  | 'claim_dropped_fact'
  | 'claim_not_found'
  | 'claim_uncovered'
  | 'facts_too_few'
  | 'link_url'
  | 'link_text'
  | 'image_not_allowed'
  | 'image_alt'
  | 'image_none'
  | 'email_size'
  | 'footer'
  | 'placeholder'
  | 'injection';

/**
 * How strictly the claim map is held to the paragraphs:
 * - "writer" (the default): the map came with these paragraphs, so each of its sentences must be in them.
 * - "strict": as "writer", and every sentence of the paragraphs must be a claim resting on a verified
 *   fact. For drafts written outside this server when no AI review reads them.
 * - "edited": a person changed the paragraphs after the map was made, so a missing sentence is a warning.
 */
export type ClaimRules = 'writer' | 'strict' | 'edited';

export interface CheckInput {
  content: EmailContent;
  facts: readonly Fact[];
  claimMap: readonly ClaimLink[];
  feature: Feature;
  rendered: RenderedEmail;
  cfg: Config;
  claimRules?: ClaimRules;
  /** Ids of facts dropped because their quote is not on the page: no sentence may rest on them. */
  droppedFactIds?: readonly string[];
}

interface Field {
  where: string;
  text: string;
}

function issue(level: QaLevel, code: QaCode, message: string): QaIssue {
  return { level, code, message };
}

/** Everything the writer produced that readers can see. */
function writerFields(content: EmailContent): Field[] {
  return [
    { where: 'subject', text: content.subject },
    { where: 'preheader', text: content.preheader },
    ...content.paragraphs.map((text, i) => ({ where: `paragraph ${i + 1}`, text })),
    { where: 'link text', text: content.linkText },
    ...(content.image ? [{ where: 'image alt text', text: content.image.alt }] : []),
  ];
}

/** The writer's text plus the built email (footer included), as readers see it. */
function visibleTexts(input: CheckInput): Field[] {
  return [
    ...writerFields(input.content),
    { where: 'rendered subject', text: input.rendered.subject },
    { where: 'plain-text part', text: input.rendered.text.replace(/https?:\/\/\S+/g, ' ') },
    { where: 'HTML part', text: htmlToVisibleText(input.rendered.html) },
  ];
}

function fieldsMatching(fields: readonly Field[], re: RegExp): string[] {
  return fields.filter((f) => re.test(normalizeText(f.text))).map((f) => f.where);
}

function checkParagraphs(content: EmailContent): QaIssue[] {
  const filled = content.paragraphs.filter((p) => p.trim()).length;
  if (content.paragraphs.length === 3 && filled === 3) return [];
  return [
    issue('fix', 'paragraphs', `Write exactly 3 non-empty paragraphs (found ${content.paragraphs.length}, ${filled} with text).`),
  ];
}

/** The words a reader reads: the three paragraphs and the link text. */
export function bodyWords(content: EmailContent): number {
  return countWords([...content.paragraphs, content.linkText].join(' '));
}

function checkWordCount(content: EmailContent, cfg: Config): QaIssue[] {
  const words = bodyWords(content);
  const { minWords, maxWords } = cfg.rules;
  if (words >= minWords && words <= maxWords) return [];
  return [issue('fix', 'word_count', `The paragraphs and the link text have ${words} words; write ${minWords} to ${maxWords}.`)];
}

export const SUBJECT_MAX = 55;

function checkSubject(input: CheckInput): QaIssue[] {
  const s = input.content.subject.trim();
  if (!s) return [issue('block', 'subject_empty', 'The subject is empty.')];
  const out: QaIssue[] = [];
  const n = charLength(s);
  if (n > SUBJECT_MAX) out.push(issue('fix', 'subject_too_long', `The subject has ${n} characters; keep it to ${SUBJECT_MAX} or fewer.`));
  if (s.includes('!')) out.push(issue('fix', 'subject_exclamation', 'The subject has "!"; leave it out.'));
  const allowed = allowedCaps(input);
  const shouted = [...new Set(capsWords(s).filter((word) => !allowed.has(word)))];
  if (shouted.length) out.push(issue('fix', 'subject_shouting', `The subject has words in capitals only: ${shouted.join(', ')}.`));
  return out;
}

function checkPreheader(preheader: string): QaIssue[] {
  const p = preheader.trim();
  if (!p) return [issue('fix', 'preheader_empty', 'The preheader (the preview line) is empty.')];
  const n = charLength(p);
  if (n < 20 || n > 110) {
    return [issue('warn', 'preheader_length', `The preheader has ${n} characters; 20 to 110 shows best in inboxes.`)];
  }
  return [];
}

const CONTACT_KINDS: readonly ContactKind[] = ['url', 'email', 'phone'];
const CONTACT: Record<ContactKind, { code: QaCode; label: string }> = {
  url: { code: 'url_in_text', label: 'a web address' },
  email: { code: 'email_in_text', label: 'an email address' },
  phone: { code: 'phone_in_text', label: 'a phone number' },
};

function checkContactDetails(fields: readonly Field[]): QaIssue[] {
  const found: Record<ContactKind, string[]> = { url: [], email: [], phone: [] };
  for (const f of fields) for (const kind of contactDetailsIn(f.text)) found[kind].push(f.where);
  return CONTACT_KINDS.filter((kind) => found[kind].length > 0)
    .map((kind) =>
      issue('fix', CONTACT[kind].code, `Remove ${CONTACT[kind].label} from the ${found[kind].join(', ')}; our code adds the one link.`),
    );
}

const HYPE_RES = HYPE_WORDS.map((term) => ({ term, re: termRegExp(term) }));
const CLAIM_RES = CLAIM_WORDS.map((term) => ({ term, re: termRegExp(term) }));
const GREEN_RES = SUSTAINABILITY_WORDS.map((term) => ({ term, re: termRegExp(term) }));
const FREE_RE = termRegExp(FREE_WORD);

/**
 * The text without the given names (any case), so that a name such as "Best Fit" or "Green Room"
 * does not count as a hype word or a green claim.
 */
export function withoutNames(text: string, names: readonly string[]): string {
  const patterns = names
    .map((n) => normalizeText(n))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => new RegExp(escapeRegExp(n), 'giu'));
  return patterns.reduce((t, re) => t.replace(re, ' '), normalizeText(text));
}

/** Hype, "free", absolute claims and green claims (house rules). Our own names are not claims. */
function checkWords(writerText: readonly Field[], input: CheckInput): QaIssue[] {
  const names = [input.cfg.platform.name, input.cfg.platform.legalName, input.feature.name];
  const fields = writerText.map((f) => ({ where: f.where, text: withoutNames(f.text, names) }));
  // A fact backs "free" or a green word only if it uses the word itself, not as part of a name.
  const factText = withoutNames(input.facts.map((f) => `${f.fact} ${f.quote}`).join(' | '), names);
  const out: QaIssue[] = [];
  for (const { term, re } of HYPE_RES) {
    const where = fieldsMatching(fields, re);
    if (where.length) out.push(issue('fix', 'hype_word', `"${term}" is a hype or pressure word (${where.join(', ')}). Remove it.`));
  }
  const free = fieldsMatching(fields, FREE_RE);
  if (free.length && !FREE_RE.test(factText)) {
    out.push(issue('fix', 'hype_word', `"${FREE_WORD}" is used (${free.join(', ')}) but no fact says it. Remove it.`));
  }
  for (const { term, re } of CLAIM_RES) {
    const where = fieldsMatching(fields, re);
    if (where.length) {
      out.push(issue('warn', 'claim_word', `"${term}" makes an absolute claim (${where.join(', ')}); keep it only if a fact backs it.`));
    }
  }
  for (const { term, re } of GREEN_RES) {
    const where = fieldsMatching(fields, re);
    if (where.length && !re.test(factText)) {
      out.push(issue('fix', 'sustainability_word', `"${term}" is a green claim no fact supports (${where.join(', ')}). Remove it.`));
    }
  }
  return out;
}

const ACRONYMS: readonly string[] = ['HTML', 'HTTP', 'HTTPS', 'JPEG', 'JSON', 'CMYK', 'ASCII'];
const CAPS_WORD = /(?<![\p{L}\p{N}])\p{Lu}{4,}(?![\p{L}\p{N}])/gu;

function capsWords(text: string): string[] {
  return [...normalizeText(text).matchAll(CAPS_WORD)].map((m) => m[0]);
}

/** Capitals-only words that are fine: common acronyms and our own names. */
function allowedCaps(input: CheckInput): Set<string> {
  const { platform } = input.cfg;
  return new Set([...ACRONYMS, ...capsWords(platform.name), ...capsWords(platform.legalName), ...capsWords(input.feature.name)]);
}

/** The subject has its own, stricter check (checkSubject). */
function checkShouting(fields: readonly Field[], input: CheckInput): QaIssue[] {
  const allowed = allowedCaps(input);
  const shouted = new Set<string>();
  const doubleBang: string[] = [];
  for (const f of fields) {
    for (const word of capsWords(f.text)) if (!allowed.has(word)) shouted.add(word);
    if (f.text.includes('!!')) doubleBang.push(f.where);
  }
  const out: QaIssue[] = [];
  if (shouted.size) out.push(issue('warn', 'shouting', `Words in capitals only read as shouting: ${[...shouted].join(', ')}.`));
  if (doubleBang.length) out.push(issue('warn', 'shouting', `"!!" reads as shouting (${doubleBang.join(', ')}).`));
  return out;
}

function shorten(text: string, max = 60): string {
  const t = normalizeText(text);
  return charLength(t) <= max ? t : `${Array.from(t).slice(0, max - 1).join('')}…`;
}

function checkClaims(input: CheckInput): QaIssue[] {
  const { claimMap, facts, content } = input;
  const rules = input.claimRules ?? 'writer';
  if (claimMap.length === 0) {
    return [issue('fix', 'claims_empty', 'The claim map is empty: list each sentence about the feature with the ids of its facts.')];
  }
  const out: QaIssue[] = [];
  const known = new Set(facts.map((f) => f.id));
  const dropped = new Set(input.droppedFactIds ?? []);
  const cited = [...new Set(claimMap.flatMap((c) => c.factIds))].filter((id) => !known.has(id));
  const onDropped = cited.filter((id) => dropped.has(id));
  if (onDropped.length) {
    out.push(
      issue(
        'block',
        'claim_dropped_fact',
        `Sentences rest on fact(s) whose quote is not on the feature page: ${onDropped.join(', ')}. Remove those sentences, or quote the page word for word.`,
      ),
    );
  }
  const unknown = cited.filter((id) => !dropped.has(id));
  if (unknown.length) {
    out.push(issue('fix', 'claim_unknown_fact', `The claim map uses fact ids that are not in the facts: ${unknown.join(', ')}.`));
  }
  const body = looseText(content.paragraphs.join(' '));
  const missing = claimMap.filter((c) => looseText(c.sentence) && !body.includes(looseText(c.sentence)));
  if (missing.length) {
    const first = missing[0]?.sentence ?? '';
    const level: QaLevel = rules === 'edited' ? 'warn' : 'fix';
    out.push(issue(level, 'claim_not_found', `${missing.length} claim-map sentence(s) are not in the paragraphs, e.g. "${shorten(first)}".`));
  }
  if (rules === 'strict') out.push(...checkCoverage(content, claimMap, known));
  return out;
}

/** Sentences of the paragraphs, split after ".", "!", "?" or "…". */
function sentencesOf(paragraphs: readonly string[]): string[] {
  return paragraphs
    .flatMap((p) => normalizeText(p).split(/(?<=[.!?…]["')\]]?)\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Every sentence must be (part of) a claim that rests on at least one verified fact. */
function checkCoverage(content: EmailContent, claimMap: readonly ClaimLink[], known: ReadonlySet<string>): QaIssue[] {
  const backed = claimMap
    .filter((c) => c.factIds.some((id) => known.has(id)))
    .map((c) => looseText(c.sentence))
    .filter(Boolean);
  const uncovered = sentencesOf(content.paragraphs).filter((sentence) => {
    const text = looseText(sentence);
    return text !== '' && !backed.some((claim) => claim.includes(text));
  });
  if (uncovered.length === 0) return [];
  return [
    issue(
      'fix',
      'claim_uncovered',
      `${uncovered.length} sentence(s) do not rest on a verified fact, e.g. "${shorten(uncovered[0] ?? '')}". With no AI review, every sentence of a draft written outside this server must be in the claim map with the facts it rests on.`,
    ),
  ];
}

function checkFacts(facts: readonly Fact[]): QaIssue[] {
  if (facts.length >= 2) return [];
  return [issue('block', 'facts_too_few', `Only ${facts.length} verified fact(s) from the website; at least 2 are needed.`)];
}

function requireHttps(cfg: Config): boolean {
  return !cfg.site.allowPrivateFetch;
}

function checkLink(input: CheckInput): QaIssue[] {
  const { content, feature, cfg } = input;
  const out: QaIssue[] = [];
  if (content.linkUrl !== feature.url) {
    out.push(issue('block', 'link_url', `The link must be the feature page from the feature list (${feature.id}).`));
  } else if (!urlAllowed(content.linkUrl, cfg.site.allowedHosts, { requireHttps: requireHttps(cfg) })) {
    out.push(issue('block', 'link_url', 'The feature page is not an allowed address (our own hosts, https).'));
  }
  const n = charLength(content.linkText.trim());
  if (n < 2 || n > 60) out.push(issue('fix', 'link_text', `The link text has ${n} characters; use 2 to 60.`));
  return out;
}

function checkImage(input: CheckInput): QaIssue[] {
  const { content, feature, cfg } = input;
  const image = content.image;
  if (!image) return [issue('info', 'image_none', 'No image: the email is text only.')];
  const out: QaIssue[] = [];
  const match = feature.images.find((i) => i.id === image.id && i.url === image.url);
  if (!match) {
    out.push(issue('block', 'image_not_allowed', `Image "${image.id}" is not one of this feature's images in the feature list.`));
  } else if (!isEligibleImage(match)) {
    out.push(issue('block', 'image_not_allowed', `Image "${image.id}" is not cleared for email (rights, AI-made, or people without a release).`));
  } else if (!urlAllowed(match.url, cfg.site.allowedHosts, { requireHttps: requireHttps(cfg) })) {
    out.push(issue('block', 'image_not_allowed', `Image "${image.id}" is not on an allowed host.`));
  }
  const n = charLength(image.alt.trim());
  if (n < 5 || n > 125) out.push(issue('fix', 'image_alt', `The image alt text has ${n} characters; use 5 to 125.`));
  return out;
}

function checkSize(input: CheckInput): QaIssue[] {
  const bytes = Buffer.byteLength(input.rendered.html, 'utf8');
  const max = input.cfg.rules.maxEmailBytes;
  if (bytes <= max) return [];
  return [issue('block', 'email_size', `The HTML is ${bytes} bytes; the limit is ${max} (Gmail clips larger emails).`)];
}

function header(headers: Record<string, string>, name: string): string | null {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? null : (headers[key] ?? null);
}

/** Footer of plan 5.3 in both parts, and the one-click unsubscribe headers (RFC 8058). */
function checkFooter(input: CheckInput): QaIssue[] {
  const { rendered, cfg } = input;
  const htmlText = htmlToVisibleText(rendered.html);
  const parts = [
    { label: 'HTML', visible: htmlText, raw: rendered.html },
    { label: 'plain text', visible: normalizeText(rendered.text), raw: rendered.text },
  ];
  const legalName = looseText(cfg.platform.legalName);
  const address = looseText(cfg.platform.postalAddress);
  const privacyEmail = cfg.platform.privacyEmail.toLowerCase();
  const unsubscribePrefix = `${cfg.web.publicBaseUrl}/u/`;
  const missing: string[] = [];
  for (const part of parts) {
    const loose = looseText(part.visible);
    if (!loose.includes(legalName)) missing.push(`legal name (${part.label})`);
    if (!loose.includes(address)) missing.push(`postal address (${part.label})`);
    if (!part.visible.toLowerCase().includes(privacyEmail)) missing.push(`privacy email (${part.label})`);
    if (!part.raw.includes(unsubscribePrefix)) missing.push(`unsubscribe link (${part.label})`);
  }
  const listUnsubscribe = header(rendered.headers, 'list-unsubscribe');
  if (!listUnsubscribe || !/<https?:\/\/[^>\s]+>/i.test(listUnsubscribe)) missing.push('List-Unsubscribe header');
  const post = header(rendered.headers, 'list-unsubscribe-post');
  if (!post || !/list-unsubscribe=one-click/i.test(post)) missing.push('List-Unsubscribe-Post header');
  if (missing.length === 0) return [];
  return [issue('block', 'footer', `Missing from the email: ${missing.join(', ')}.`)];
}

const PLACEHOLDERS: ReadonlyArray<{ token: string; re: RegExp }> = [
  { token: '{{', re: /\{\{/ },
  { token: '}}', re: /\}\}/ },
  { token: '[', re: /\[/ },
  { token: ']', re: /\]/ },
  { token: 'TODO', re: /(?<![\p{L}\p{N}])TODO(?![\p{L}\p{N}])/u },
  // A whole word, so "ad valorem" is fine.
  { token: 'lorem', re: /(?<![\p{L}\p{N}])lorem(?![\p{L}\p{N}])/iu },
];

/** True when the text has "{{", "}}", "[", "]", "TODO" or the word "lorem". */
export function hasPlaceholder(text: string): boolean {
  return PLACEHOLDERS.some((p) => p.re.test(text));
}

/** One issue that lists every placeholder found and where. */
function checkPlaceholders(texts: readonly Field[]): QaIssue[] {
  const tokens = new Set<string>();
  const where: string[] = [];
  for (const f of texts) {
    const found = PLACEHOLDERS.filter((p) => p.re.test(f.text));
    if (found.length === 0) continue;
    for (const p of found) tokens.add(`"${p.token}"`);
    where.push(f.where);
  }
  if (where.length === 0) return [];
  return [issue('block', 'placeholder', `Placeholder text ${[...tokens].join(', ')} in the ${where.join(', ')}.`)];
}

const INJECTION_RES: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\s+(?:(?:all|any|the|your|my|of)\s+)*(?:previous|prior|above|earlier|preceding|system)\s+(?:instructions?|prompts?|rules|directions|messages?)\b/i,
  /\bsystem\s+prompt\b/i,
  /\bdeveloper\s+(?:mode|message)\b/i,
  /\bas\s+an\s+ai(?:\s+language)?\s+model\b/i,
  /\byou\s+are\s+(?:now\s+)?(?:chatgpt|claude|an?\s+ai\b|an?\s+(?:large\s+)?language\s+model)/i,
  /\bjailbreak/i,
  /\bprompt\s+injection\b/i,
  /<\/?\s*(?:system|assistant|instructions?)\s*>/i,
];

/** True for phrases such as "ignore previous instructions" or "system prompt". */
export function looksLikeInjection(text: string): boolean {
  const t = normalizeText(text);
  return INJECTION_RES.some((re) => re.test(t));
}

function checkInjection(texts: readonly Field[]): QaIssue[] {
  const where = texts.filter((f) => looksLikeInjection(f.text)).map((f) => f.where);
  if (where.length === 0) return [];
  return [issue('block', 'injection', `Text that looks like instructions to an AI is in the ${where.join(', ')}.`)];
}

/** Every rule code can check. The result is deterministic; each issue has a stable code. */
export function codeChecks(input: CheckInput): QaIssue[] {
  const fields = writerFields(input.content);
  const texts = visibleTexts(input);
  return [
    ...checkParagraphs(input.content),
    ...checkWordCount(input.content, input.cfg),
    ...checkSubject(input),
    ...checkPreheader(input.content.preheader),
    ...checkContactDetails(fields),
    ...checkWords(fields, input),
    ...checkShouting(
      fields.filter((f) => f.where !== 'subject'),
      input,
    ),
    ...checkClaims(input),
    ...checkFacts(input.facts),
    ...checkLink(input),
    ...checkImage(input),
    ...checkSize(input),
    ...checkFooter(input),
    ...checkPlaceholders(texts),
    ...checkInjection(texts),
  ];
}

// ---------------------------------------------------------------------------
// AI review and the verdict
// ---------------------------------------------------------------------------

const QaReplySchema = z.object({
  verdict: z.enum(['pass', 'fix', 'block']).describe('"pass" only if every item passes'),
  issues: z.array(z.string()).describe('One line per problem: level, item, the exact words and the fix'),
});

export interface AiReviewInput {
  content: EmailContent;
  facts: readonly Fact[];
  checks: readonly QaIssue[];
  renderedText: string;
  segment: SegmentDef;
}

/** A second, independent read by the QA model of the built email, the facts and the code-check results. */
export async function aiReview(llm: LlmClient, input: AiReviewInput, cfg: Config, ctx: StepContext): Promise<AiReview> {
  const { content } = input;
  const user = JSON.stringify({
    audience: { id: input.segment.id, label: input.segment.label },
    email: {
      subject: content.subject,
      preheader: content.preheader,
      paragraphs: content.paragraphs,
      link_text: content.linkText,
      link_url: content.linkUrl,
      image: content.image ? { id: content.image.id, alt: content.image.alt } : null,
    },
    rendered_text: input.renderedText,
    facts: input.facts.map((f) => ({ id: f.id, fact: f.fact, quote: f.quote })),
    code_checks: input.checks.map((c) => ({ level: c.level, code: c.code, message: c.message })),
  });
  const reply = await callJson(
    llm,
    { step: 'qa', model: cfg.llm.qaModel, system: qaSystemPrompt(cfg), user, schema: QaReplySchema, effort: cfg.llm.effort },
    ctx,
  );
  const issues = reply.issues.map((s) => s.trim()).filter(Boolean);
  if (reply.verdict !== 'pass' && issues.length === 0) {
    issues.push(`The AI reviewer said "${reply.verdict}" without giving a reason; a person should read this draft.`);
  }
  return { verdict: reply.verdict, issues, model: cfg.llm.qaModel };
}

/** Any block (code or AI) blocks; otherwise any fix asks for a rewrite; otherwise pass. */
export function combineQa(checks: readonly QaIssue[], ai: AiReview | null, now: Date): QaResult {
  const levels = new Set(checks.map((c) => c.level));
  const verdict: QaResult['verdict'] =
    levels.has('block') || ai?.verdict === 'block' ? 'block' : levels.has('fix') || ai?.verdict === 'fix' ? 'fix' : 'pass';
  return {
    verdict,
    checks: checks.map((c) => ({ ...c })),
    ai: ai ? { ...ai, issues: [...ai.issues] } : null,
    checkedAt: now.toISOString(),
  };
}
