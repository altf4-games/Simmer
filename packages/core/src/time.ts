/**
 * Time-zone arithmetic with Intl only (no dependencies, no I/O).
 * All instants are epoch milliseconds in UTC.
 */

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** True if `tz` is an IANA zone this runtime understands. */
export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function localParts(instant: number, tz: string): LocalParts {
  const parts = formatter(tz).formatToParts(new Date(instant));
  const get = (t: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === t)?.value ?? '0';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAYS.indexOf(get('weekday')),
  };
}

/** Offset of `tz` from UTC at `instant`, in milliseconds (positive east of UTC). */
export function tzOffset(instant: number, tz: string): number {
  const p = localParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The UTC instant at which the wall clock in `tz` reads the given local time.
 * Month and day may overflow (Date.UTC normalises them). For times skipped by a DST jump,
 * returns the instant just after the jump.
 */
export function zonedTimeToInstant(
  tz: string,
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = wall - tzOffset(wall, tz);
  // Two refinements settle DST transitions.
  guess = wall - tzOffset(guess, tz);
  guess = wall - tzOffset(guess, tz);
  return guess;
}

/** Next local midnight in `tz` strictly after `now`. */
export function nextMidnight(now: number, tz: string): number {
  const p = localParts(now, tz);
  return zonedTimeToInstant(tz, p.year, p.month, p.day + 1);
}

/** First instant of next calendar month in `tz`, strictly after `now`. */
export function nextMonthStart(now: number, tz: string): number {
  const p = localParts(now, tz);
  return zonedTimeToInstant(tz, p.year, p.month + 1, 1);
}

/**
 * The "night" an instant belongs to, as the local date on which that night started: anything before
 * local noon belongs to the day before.
 */
export function nightOf(now: number, tz: string): string {
  const local = new Date(now + tzOffset(now, tz));
  if (local.getUTCHours() < 12) local.setUTCDate(local.getUTCDate() - 1);
  return local.toISOString().slice(0, 10);
}

/** Parse a Go-style duration as sent by OpenAI-compatible APIs: "1m30.5s", "6ms", "2h", "45s". */
export function parseGoDuration(text: string): number | null {
  const s = text.trim();
  if (!s) return null;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let consumed = 0;
  for (const m of s.matchAll(re)) {
    const n = Number(m[1]);
    const unit = m[2];
    total += unit === 'h' ? n * HOUR : unit === 'm' ? n * MINUTE : unit === 's' ? n * 1000 : n;
    consumed += m[0].length;
  }
  if (consumed !== s.length) {
    // A bare number is seconds (Retry-After style).
    if (/^\d+(\.\d+)?$/.test(s)) return Number(s) * 1000;
    return null;
  }
  return total;
}

/** Parse an HTTP Retry-After value (delta seconds or HTTP date) into an absolute instant. */
export function parseRetryAfter(value: string | undefined | null, now: number): number | null {
  if (value == null) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return now + Number(v) * 1000;
  const date = Date.parse(v);
  return Number.isNaN(date) ? null : date;
}

export function iso(instant: number): string {
  return new Date(instant).toISOString();
}
