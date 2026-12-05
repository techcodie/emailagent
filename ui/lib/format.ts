/**
 * How the app writes dates and numbers: dates in the company's time zone ("Tue 9 Dec, 11:00"),
 * relative times ("5 minutes ago") and Indian digit grouping (1,23,456).
 */

let companyTimeZone = 'Asia/Kolkata';

/** Called once the app knows the company's time zone from settings. */
export function setTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    companyTimeZone = timeZone;
  } catch {
    // An unknown zone keeps the previous one rather than breaking every date on screen.
  }
}

export function getTimeZone(): string {
  return companyTimeZone;
}

function parts(date: Date, options: Intl.DateTimeFormatOptions, timeZone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).formatToParts(date)) out[p.type] = p.value;
  return out;
}

function toDate(value: string | Date): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Tue 9 Dec, 11:00", with the year added when it is not this year. */
export function formatDateTime(value: string | Date, opts: { timeZone?: string; now?: Date } = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const tz = opts.timeZone ?? companyTimeZone;
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, tz);
  const thisYear = parts(opts.now ?? new Date(), { year: 'numeric' }, tz).year;
  const year = p.year !== thisYear ? ` ${p.year}` : '';
  return `${p.weekday} ${p.day} ${p.month}${year}, ${p.hour}:${p.minute}`;
}

/** "Tue 9 Dec" (with the year when it is not this year). */
export function formatDate(value: string | Date, opts: { timeZone?: string; now?: Date } = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const tz = opts.timeZone ?? companyTimeZone;
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }, tz);
  const thisYear = parts(opts.now ?? new Date(), { year: 'numeric' }, tz).year;
  return `${p.weekday} ${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}`;
}

/** "11:00" in the company's time zone. */
export function formatTime(value: string | Date, opts: { timeZone?: string } = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const p = parts(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, opts.timeZone ?? companyTimeZone);
  return `${p.hour}:${p.minute}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "just now", "5 minutes ago", "yesterday", "in 2 hours"; older than a week gives the date. */
export function formatRelative(value: string | Date, now: Date = new Date(), opts: { timeZone?: string } = {}): string {
  const d = toDate(value);
  if (!d) return '';
  const seconds = Math.round((now.getTime() - d.getTime()) / 1000);
  const future = seconds < 0;
  const s = Math.abs(seconds);
  const say = (text: string) => (future ? `in ${text}` : `${text} ago`);
  if (s < 45) return future ? 'in a moment' : 'just now';
  if (s < 90) return say('1 minute');
  const minutes = Math.round(s / 60);
  if (minutes < 60) return say(plural(minutes, 'minute'));
  const hours = Math.round(minutes / 60);
  if (hours < 24) return say(plural(hours, 'hour'));
  const days = Math.round(hours / 24);
  if (days === 1) return future ? 'tomorrow' : 'yesterday';
  if (days < 7) return say(plural(days, 'day'));
  return formatDate(d, { timeZone: opts.timeZone, now });
}

const grouping = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** Indian digit grouping: 123456 → "1,23,456". */
export function formatNumber(n: number): string {
  return Number.isFinite(n) ? grouping.format(n) : '–';
}

/** A ratio as a percent: 0.0234 → "2.3%". Whole numbers drop the decimal: 0.5 → "50%". */
export function formatPercent(ratio: number, digits = 1): string {
  if (!Number.isFinite(ratio)) return '–';
  const value = ratio * 100;
  const rounded = Number(value.toFixed(digits));
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(digits)}%`;
}

/** Rupees with Indian grouping: 1234.5 → "₹1,235"; small amounts keep paise: 12.5 → "₹12.50". */
export function formatRupees(amount: number): string {
  if (!Number.isFinite(amount)) return '–';
  if (Math.abs(amount) < 100 && !Number.isInteger(amount)) return `₹${amount.toFixed(2)}`;
  return `₹${grouping.format(Math.round(amount))}`;
}

/** "Meera Iyer" → "MI" for avatars. */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** "1 contact", "3 contacts". */
export function count(n: number, word: string, pluralWord = `${word}s`): string {
  return `${formatNumber(n)} ${n === 1 ? word : pluralWord}`;
}

/** A count on a badge stays small and calm: anything over 9 reads "9+". */
export function badgeCount(n: number): string {
  return n > 9 ? '9+' : String(Math.max(0, Math.floor(n)));
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/g;

/** Long tracked addresses in our own emails read as "(link to example.com)" in the app. */
export function shortenLinks(text: string): string {
  return text.replace(URL_IN_TEXT, (match) => {
    const trail = /[.,;:!?)]+$/.exec(match)?.[0] ?? '';
    const url = match.slice(0, match.length - trail.length);
    try {
      return `(link to ${new URL(url).hostname.replace(/^www\./, '')})${trail}`;
    } catch {
      return `(link)${trail}`;
    }
  });
}
