import { Cron } from 'croner';

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function isValidCron(pattern: string, timezone: string): boolean {
  try {
    const job = new Cron(pattern, { timezone, paused: true });
    job.stop();
    return true;
  } catch {
    return false;
  }
}

/** The next time `pattern` fires after `from`, read in `timezone`. */
export function nextCronRun(pattern: string, timezone: string, from: Date): Date | null {
  const job = new Cron(pattern, { timezone, paused: true });
  try {
    return job.nextRun(from);
  } finally {
    job.stop();
  }
}

/** Calendar day (YYYY-MM-DD) of `date` in `timezone`. Used for daily sending caps. */
export function localDay(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Human-readable time, e.g. "Tue, 8 Dec 2026, 11:00 IST". */
export function formatLocal(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(date);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function addHours(date: Date, hours: number): Date {
  return addMinutes(date, hours * 60);
}
