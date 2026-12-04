/**
 * The email copy: subject, preheader, three paragraphs, link text and image. Claude writes it from
 * the verified facts (plan 6.3 and 6.4), or, offline, it is put together from the fact sentences
 * themselves. The link is always the feature page; the image is one of the approved images or none.
 */
import { z } from 'zod';
import type { Config, SegmentDef } from '../config.js';
import { callJson, type LlmClient, type StepContext } from '../llm/client.js';
import { FREE_WORD, HYPE_WORDS, SUSTAINABILITY_WORDS, writerSystemPrompt } from '../llm/prompts.js';
import type { ClaimLink, EmailContent, Fact, Feature, FeatureImage, ImageRef } from '../types.js';
import { log } from '../util/log.js';
import {
  bodyWords,
  charLength,
  contactDetailsIn,
  countWords,
  hasPlaceholder,
  isEligibleImage,
  looksLikeInjection,
  normalizeText,
  SUBJECT_MAX,
  termRegExp,
  withoutNames,
} from './qa.js';

export interface WriteInput {
  feature: Feature;
  segment: SegmentDef;
  facts: readonly Fact[];
  images: readonly FeatureImage[];
  recentSubjects: readonly string[];
  qaNotes?: readonly string[];
}

export interface WriteOutput {
  content: EmailContent;
  claimMap: ClaimLink[];
  notes: string[];
  writer: string;
}

export const OFFLINE_WRITER = 'offline-template';

function shorten(value: string, max = 80): string {
  const t = normalizeText(value);
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// With Claude
// ---------------------------------------------------------------------------

const WriterReplySchema = z.object({
  subject: z.string().describe('At most 55 characters'),
  preheader: z.string().describe('30 to 90 characters; adds to the subject'),
  paragraphs: z.array(z.string()).describe('Exactly 3 paragraphs of plain text'),
  link_text: z.string().describe('2 to 60 characters'),
  claim_map: z
    .array(
      z.object({
        sentence: z.string().describe('The sentence exactly as it appears in the paragraphs'),
        fact_ids: z.array(z.string()).describe('Ids of the facts it rests on'),
      }),
    )
    .describe('Every sentence that says something about the feature'),
  image_id: z.string().nullable().describe('One of the given image ids, or null'),
  image_alt: z.string().nullable().describe('5 to 125 characters, or null when image_id is null'),
  notes: z.array(z.string()).describe('What a person should know; [] if nothing'),
});

function writerMessage(input: WriteInput, images: readonly FeatureImage[], cfg: Config): string {
  // No URLs on purpose: the model never writes a link. Code adds the feature page.
  return JSON.stringify({
    audience: { id: input.segment.id, label: input.segment.label },
    feature: { id: input.feature.id, name: input.feature.name, angle_hint: input.feature.angleHint },
    facts: input.facts.map((f) => ({ id: f.id, fact: f.fact, quote: f.quote })),
    images: images.map((i) => ({ id: i.id, alt: i.alt, owner: i.owner, shows_people: i.showsPeople })),
    recent_subjects: [...input.recentSubjects],
    qa_notes: [...(input.qaNotes ?? [])],
    word_target: { min: cfg.rules.minWords, max: cfg.rules.maxWords },
  });
}

/** The image the writer chose, if it is one of the approved images offered; otherwise none, with a note. */
function chosenImage(
  id: string | null,
  alt: string | null,
  images: readonly FeatureImage[],
  notes: string[],
): ImageRef | null {
  const wanted = id?.trim() ?? '';
  if (!wanted) {
    notes.push(images.length ? 'The writer chose no image.' : 'This feature has no approved image, so the email has none.');
    return null;
  }
  const image = images.find((i) => i.id === wanted);
  if (!image) {
    notes.push(`The writer chose image "${shorten(wanted, 40)}", which is not an approved image for this feature; the email has no image.`);
    return null;
  }
  return { id: image.id, url: image.url, alt: alt?.trim() || image.alt.trim() };
}

async function writeWithAi(llm: LlmClient, input: WriteInput, cfg: Config, ctx: StepContext): Promise<WriteOutput> {
  const images = input.images.filter(isEligibleImage);
  const reply = await callJson(
    llm,
    {
      step: 'write',
      model: cfg.llm.model,
      system: writerSystemPrompt(cfg),
      user: writerMessage(input, images, cfg),
      schema: WriterReplySchema,
      effort: cfg.llm.effort,
    },
    ctx,
  );
  const notes = reply.notes.map((s) => s.trim()).filter(Boolean);
  const content: EmailContent = {
    subject: reply.subject.trim(),
    preheader: reply.preheader.trim(),
    // As returned: the code checks catch a wrong count.
    paragraphs: reply.paragraphs.map((p) => p.trim()),
    linkText: reply.link_text.trim(),
    linkUrl: input.feature.url,
    image: chosenImage(reply.image_id, reply.image_alt, images, notes),
  };
  const claimMap = reply.claim_map.map((c) => ({
    sentence: c.sentence.trim(),
    factIds: c.fact_ids.map((id) => id.trim()).filter(Boolean),
  }));
  return { content, claimMap, notes, writer: cfg.llm.model };
}

// ---------------------------------------------------------------------------
// Offline template: fact sentences and neutral joining phrases, nothing else
// ---------------------------------------------------------------------------

const PREHEADER_MAX = 110;
const LINK_TEXT_MAX = 60;
/** The template never uses a sentence with these words, even when a fact backs them. */
const BANNED_RES = [...HYPE_WORDS, FREE_WORD, ...SUSTAINABILITY_WORDS].map(termRegExp);

/** At most `max` characters, cut at the last space that fits; ends with "…" when asked. */
function cutAtWord(text: string, max: number, ellipsis = false): string {
  const chars = Array.from(normalizeText(text));
  if (chars.length <= max) return chars.join('');
  const room = ellipsis ? max - 1 : max;
  const head = chars.slice(0, room + 1).join('');
  const space = head.lastIndexOf(' ');
  const cut = (space > 0 ? head.slice(0, space) : chars.slice(0, room).join('')).replace(/[\s,;:.\-]+$/, '');
  return ellipsis ? `${cut}…` : cut;
}

function asSentence(text: string): string {
  const t = normalizeText(text);
  if (!t) return '';
  return /[.!?…]["')\]]?$/.test(t) ? t : `${t}.`;
}

/**
 * A fact sentence the template may use as it is: no banned words (our own names aside), contact
 * details, placeholders or instructions.
 */
function usableSentence(sentence: string, names: readonly string[]): boolean {
  const claims = withoutNames(sentence, names);
  return (
    sentence.length > 0 &&
    !BANNED_RES.some((re) => re.test(claims)) &&
    contactDetailsIn(sentence).length === 0 &&
    !hasPlaceholder(sentence) &&
    !looksLikeInjection(sentence)
  );
}

function sameText(a: string, b: string): boolean {
  return normalizeText(a).toLowerCase() === normalizeText(b).toLowerCase();
}

function offlineSubject(name: string, recent: readonly string[]): { subject: string; repeated: boolean } {
  const candidates = [`A look at ${name}`, `About ${name}`, name].map((s) => normalizeText(s));
  const fresh = candidates.find((s) => charLength(s) <= SUBJECT_MAX && !recent.some((r) => sameText(r, s)));
  if (fresh) return { subject: fresh, repeated: false };
  const fallback = cutAtWord(name, SUBJECT_MAX);
  return { subject: fallback, repeated: recent.some((r) => sameText(r, fallback)) };
}

/** Three paragraphs: the opener and the first fact; the next facts; the rest and the closing line. */
function layout(intro: string, sentences: readonly string[], closing: string): string[] {
  const [first, ...rest] = sentences;
  if (first === undefined) return [intro, 'The feature page has more about it.', closing];
  if (rest.length === 0) return [intro, first, closing];
  const middle = Math.ceil(rest.length / 2);
  return [`${intro} ${first}`, rest.slice(0, middle).join(' '), [...rest.slice(middle), closing].join(' ')];
}

function offlineDraft(input: WriteInput, cfg: Config): WriteOutput {
  const { minWords, maxWords } = cfg.rules;
  const name = normalizeText(input.feature.name);
  const intro = `This is a short note about ${name}, a feature of ${normalizeText(cfg.platform.name)}.`;
  const closing = 'If it sounds useful, the link below has the details.';

  const linkText = cutAtWord(`See ${name}`, LINK_TEXT_MAX);

  const names = [cfg.platform.name, cfg.platform.legalName, input.feature.name];
  const candidates = input.facts.map((fact) => ({ fact, sentence: asSentence(fact.fact) }));
  const usable = candidates.filter((c) => usableSentence(c.sentence, names));
  // The word target counts the link text too: it is part of what the reader reads.
  let words = countWords(intro) + countWords(closing) + countWords(linkText);
  const chosen: typeof usable = [];
  for (const c of usable) {
    if (words >= minWords) break;
    const w = countWords(c.sentence);
    if (words + w > maxWords) continue;
    chosen.push(c);
    words += w;
  }

  const paragraphs = layout(intro, chosen.map((c) => c.sentence), closing);
  const { subject, repeated } = offlineSubject(name, input.recentSubjects);
  const firstSentence = chosen[0]?.sentence ?? `${name} on ${normalizeText(cfg.platform.name)}.`;
  const image = input.images.find(isEligibleImage);

  const notes = ['Written without AI by the offline template: every sentence about the feature is copied from a fact.'];
  const left = candidates.length - usable.length;
  if (left > 0) {
    notes.push(`${left} fact(s) were left out because they contain banned words, contact details, placeholders or instructions.`);
  }
  if (words < minWords) notes.push(`The usable facts give ${words} words; the target is ${minWords} to ${maxWords}. A person should add to this draft.`);
  if (repeated) notes.push('The subject repeats a recent subject line.');
  if (input.qaNotes?.length) notes.push('The offline template cannot apply review notes; a person should edit this draft.');
  if (!image) notes.push('This feature has no approved image, so the email has none.');

  return {
    content: {
      subject,
      preheader: cutAtWord(firstSentence, PREHEADER_MAX, true),
      paragraphs,
      linkText,
      linkUrl: input.feature.url,
      image: image ? { id: image.id, url: image.url, alt: image.alt.trim() } : null,
    },
    claimMap: chosen.map((c) => ({ sentence: c.sentence, factIds: [c.fact.id] })),
    notes,
    writer: OFFLINE_WRITER,
  };
}

/** Writes the email with Claude, or with the offline template when `llm` is null. */
export async function writeEmail(llm: LlmClient | null, input: WriteInput, cfg: Config, ctx: StepContext): Promise<WriteOutput> {
  if (!input.feature.url) throw new Error(`Feature ${input.feature.id} has no page URL`);
  const out = llm ? await writeWithAi(llm, input, cfg, ctx) : offlineDraft(input, cfg);
  log.info('email written', {
    featureId: input.feature.id,
    segment: input.segment.id,
    writer: out.writer,
    paragraphs: out.content.paragraphs.length,
    words: bodyWords(out.content),
    facts: input.facts.length,
    claims: out.claimMap.length,
    imageId: out.content.image?.id ?? null,
  });
  return out;
}
