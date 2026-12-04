/**
 * The AI never sees contacts (§6 rule 6). Before Claude reads a reply, code takes out the person's
 * name, every email address, phone numbers, the quoted history and the signature. The greeting and
 * sign-off are added back by code only when sending.
 */

export const CLEAN_MAX = 4000;

const QUOTE_START = [
  /^On .{0,300}wrote:\s*$/i,
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^_{5,}\s*$/,
  /^(From|Von|De):\s.+/i,
  /^Sent from my /i,
];

/** Removes quoted history and signature, then personal details. `names` are the contact's names. */
export function cleanIncomingText(text: string, names: readonly string[] = []): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // Everything after a quote header or the signature marker is history or a signature.
    if (QUOTE_START.some((re) => re.test(trimmed))) break;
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
