/**
 * The rules that work without AI: auto-reply detection, unsubscribe phrases (always checked, even
 * when Claude is on), and offline labels with template answers.
 */
import type { InboxLabel } from '../api/contract.js';

export const UNSUBSCRIBE_RE =
  /\b(unsubscribe|remove me|take me off|stop (emailing|sending|contacting)|opt[- ]?out|(please )?(do not|don't|dont) (email|contact|mail) me)\b/i;

/** Look like a stop request but are not: "please don't unsubscribe me", "remove me from the CC". */
const NOT_A_STOP = [
  /\b(?:don't|do not|dont|never|not|won't|will not)\s+(?:want to\s+|need to\s+|please\s+)?(?:unsubscribe|remove me|take me off|opt[- ]?out)\b/gi,
  /\b(?:remove|take) me (?:off|from) (?:the |this |that )?(?:cc|bcc|copy|thread|chain|loop|conversation|meeting|call|invite)\b/gi,
];

export function isUnsubscribeRequest(cleanText: string): boolean {
  let text = cleanText.replace(/[’‘]/g, "'");
  for (const re of NOT_A_STOP) text = text.replace(re, ' ');
  return UNSUBSCRIBE_RE.test(text);
}

/** Out-of-office and other machine replies (RFC 3834 and the usual vendor headers). */
export function autoReplyKind(headers: Record<string, string>, subject: string): 'out_of_office' | 'auto_reply_or_bounce' | null {
  const auto = (headers['auto-submitted'] ?? '').trim().toLowerCase();
  const precedence = (headers['precedence'] ?? '').trim().toLowerCase();
  const machine =
    (auto !== '' && auto !== 'no') ||
    'x-autoreply' in headers ||
    'x-autorespond' in headers ||
    'x-autoreply-from' in headers ||
    /^(auto_reply|bulk|junk)$/.test(precedence);
  const outOfOffice = /\b(out of (the )?office|automatic reply|auto(matic)?[- ]?reply|on (annual )?leave|away from (the )?office)\b/i.test(subject);
  if (outOfOffice) return 'out_of_office';
  if (machine) return 'auto_reply_or_bounce';
  return null;
}

const KEYWORDS: Array<[InboxLabel, RegExp]> = [
  ['not_interested', /\b(not interested|no thanks|no, thanks|not for us|not right now|not at the moment)\b/i],
  ['wants_call', /\b(call|phone|meet|meeting|speak|demo|schedule)\b/i],
  ['interested', /\b(interested|sounds good|tell me more|keen|would love|sign me up|love to)\b/i],
];

/** Offline label for a person's reply (the order matters: "not interested" before "interested"). */
export function ruleLabel(cleanText: string): InboxLabel {
  if (isUnsubscribeRequest(cleanText)) return 'unsubscribe_request';
  for (const [label, re] of KEYWORDS) if (re.test(cleanText)) return label;
  if (cleanText.includes('?')) return 'question';
  return 'other';
}

const SUMMARIES: Record<InboxLabel, string> = {
  interested: 'Sounds interested and may want to know more.',
  question: 'Asks a question.',
  wants_call: 'Would like to talk or meet.',
  not_interested: 'Not interested for now.',
  unsubscribe_request: 'Asked to stop getting emails.',
  out_of_office: 'Out of office reply.',
  auto_reply_or_bounce: 'Automatic reply.',
  other: 'Replied to the email.',
};

export function ruleSummary(label: InboxLabel): string {
  return SUMMARIES[label];
}

const TEMPLATES: Partial<Record<InboxLabel, string>> = {
  interested:
    "Thank you for getting back to us. I'm glad this caught your eye. Would you like a short call this week, or shall I send you a few more details?",
  question: 'Thanks for your question. Let me check and come back to you shortly.',
  wants_call: 'Happy to talk. What day and time suit you this week?',
  not_interested: "Thanks for letting us know. We won't take more of your time.",
  other: 'Thank you for your reply. Let me check and come back to you shortly.',
};

/** A safe answer with no facts in it, or "" when no answer is needed. */
export function templateAnswer(label: InboxLabel): string {
  return TEMPLATES[label] ?? '';
}

export function needsReplyFor(label: InboxLabel): boolean {
  return label === 'interested' || label === 'question' || label === 'wants_call' || label === 'other';
}
