import { describe, expect, it } from 'vitest';
import {
  nextMidnight,
  nextMonthStart,
  parseGoDuration,
  parseRetryAfter,
  tzOffset,
  zonedTimeToInstant,
} from '../src/time.ts';

const t = (s: string) => Date.parse(s);

describe('nextMidnight', () => {
  it('UTC', () => {
    expect(nextMidnight(t('2026-12-13T18:30:00Z'), 'UTC')).toBe(t('2026-12-14T00:00:00Z'));
  });
  it('exactly at midnight moves to the next day', () => {
    expect(nextMidnight(t('2026-12-14T00:00:00Z'), 'UTC')).toBe(t('2026-12-15T00:00:00Z'));
  });
  it('Pacific in winter (UTC-8)', () => {
    expect(nextMidnight(t('2026-12-13T18:30:00Z'), 'America/Los_Angeles')).toBe(
      t('2026-12-14T08:00:00Z'),
    );
  });
  it('Pacific in summer (UTC-7)', () => {
    expect(nextMidnight(t('2026-07-01T12:00:00Z'), 'America/Los_Angeles')).toBe(
      t('2026-07-02T07:00:00Z'),
    );
  });
  it('India (UTC+5:30, no DST)', () => {
    expect(nextMidnight(t('2026-12-13T20:00:00Z'), 'Asia/Kolkata')).toBe(t('2026-12-14T18:30:00Z'));
  });
  it('day of a DST change (spring forward, 23-hour day)', () => {
    // 2026-03-08 is the US spring-forward day.
    expect(nextMidnight(t('2026-03-08T12:00:00Z'), 'America/Los_Angeles')).toBe(
      t('2026-03-09T07:00:00Z'),
    );
  });
});

describe('zoned helpers', () => {
  it('offset of Kolkata is +5:30', () => {
    expect(tzOffset(t('2026-01-01T00:00:00Z'), 'Asia/Kolkata')).toBe(330 * 60_000);
  });
  it('month overflow is normalised', () => {
    expect(zonedTimeToInstant('UTC', 2026, 13, 1)).toBe(t('2027-01-01T00:00:00Z'));
  });
  it('next month start', () => {
    expect(nextMonthStart(t('2026-12-13T00:00:00Z'), 'UTC')).toBe(t('2027-01-01T00:00:00Z'));
  });
});

describe('parseGoDuration', () => {
  it.each([
    ['1m26.4s', 86_400],
    ['644ms', 644],
    ['2h', 7_200_000],
    ['45s', 45_000],
    ['1h2m3s', 3_723_000],
    ['16', 16_000],
  ])('%s', (input, ms) => {
    expect(parseGoDuration(input)).toBeCloseTo(ms, 6);
  });
  it('rejects garbage', () => {
    expect(parseGoDuration('soon')).toBeNull();
    expect(parseGoDuration('')).toBeNull();
  });
});

describe('parseRetryAfter', () => {
  const now = t('2026-12-13T00:00:00Z');
  it('delta seconds', () => expect(parseRetryAfter('16', now)).toBe(now + 16_000));
  it('HTTP date', () =>
    expect(parseRetryAfter('Sun, 13 Dec 2026 00:05:00 GMT', now)).toBe(now + 300_000));
  it('missing', () => expect(parseRetryAfter(undefined, now)).toBeNull());
  it('garbage', () => expect(parseRetryAfter('later', now)).toBeNull());
});
