/**
 * The AI never sees contacts (§6 rule 6). Before Claude reads a reply, code takes out the person's
 * name, every email address, phone numbers, the quoted history and the signature. The greeting and
 * sign-off are added back by code only when sending.
 */

export const CLEAN_MAX = 4000;

const QUOTE_START = [
  /^On .{0,300}wrote:\s*$/i,
  // Zoho Mail: "---- On Tue, 09 Dec 2026 10:00:00 +0530 Rangmanch wrote ----".
  /^-{2,}\s*On .{0,300}wrote\s*:?\s*-{2,}\s*$/i,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^_{5,}\s*$/,
  /^(From|Von|De):\s.+/i,
  /^Sent from my /i,
];

/** Our own footer: whatever follows it is our weekly email quoted back, even without ">". */
const OUR_FOOTER = [/Unsubscribe with one click/i, /\/u\/[A-Za-z0-9_.-]{20,}/];
/** Lines of our email shorter than this may also be written by the person, so they do not cut. */
const OUR_LINE_MIN = 25;

/**
 * Removes quoted history and signature, then personal details. `names` are the contact's names;
 * `ourTexts` are the emails we sent in the thread, so a quote of them is cut even when the
 * person's mail app does not mark it with ">" (our footer says "unsubscribe", which must never
 * read as their request).
 */
export function cleanIncomingText(text: string, names: readonly string[] = [], ourTexts: readonly string[] = []): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const ours = new Set(ourTexts.flatMap((t) => t.replace(/\r\n?/g, '\n').split('\n')).map((l) => l.trim()).filter((l) => l.length >= OUR_LINE_MIN));
  const kept: string[] = [];
  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim();
    // Everything after a quote header or the signature marker is history or a signature.
    if (QUOTE_START.some((re) => re.test(trimmed))) break;
    if (isWrappedQuoteHeader(trimmed, lines[i + 1]?.trim() ?? '')) break;
    if (OUR_FOOTER.some((re) => re.test(trimmed)) || ours.has(trimmed)) break;
    if (line === '-- ' || trimmed === '--') break;
    if (trimmed.startsWith('>')) continue;
    kept.push(line);
  }
  let out = kept.join('\n');
  out = out.replace(/[^\s<>()[\]",;:]+@[^\s<>()[\]",;:]+\.[a-z]{2,}/gi, '[email]');
  out = out.replace(/(?:\+|\b)\d[\d\s().-]{5,}\d\b/g, (match) => (match.replace(/\D/g, '').length >= 7 ? '[phone]' : match));
  for (const name of nameParts(names)) {
    out = out.replace(new RegExp(`\\b${escapeRe(name)}\\b`, 'gi'), '[name]');
  }
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out.length > CLEAN_MAX ? `${out.slice(0, CLEAN_MAX)}…` : out;
}

/** "On Tue, 9 Dec 2026 at 10:00, Rangmanch Costumes" on one line and "<team@...> wrote:" on the next. */
function isWrappedQuoteHeader(line: string, next: string): boolean {
  return /^On\s.{0,300}$/i.test(line) && !/wrote:\s*$/i.test(line) && /^.{0,300}\bwrote:\s*$/i.test(next);
}

/** Full names and each part of at least 2 letters ("Meera Nair" → "Meera Nair", "Meera", "Nair"). */
function nameParts(names: readonly string[]): string[] {
  const parts = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    parts.add(name);
    for (const word of name.split(/\s+/)) if (word.replace(/\W/g, '').length >= 2) parts.add(word.replace(/[^\p{L}\p{N}'-]/gu, ''));
  }
  // Longest first, so "Meera Nair" goes before "Meera".
  return [...parts].filter(Boolean).sort((a, b) => b.length - a.length);
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
