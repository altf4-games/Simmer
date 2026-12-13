import { describe, expect, it } from 'vitest';
import { Config, defaultConfig } from '../src/config.ts';
import { blockedByParked, findCycle, nextStory, progress, Stories } from '../src/stories.ts';
import { story } from './fixtures.ts';

describe('config', () => {
  it('defaults are safe: free_only, zero budgets, Claude off', () => {
    const c = defaultConfig();
    expect(c.policy).toBe('free_only');
    expect(c.budget.total_usd).toBe(0);
    expect(c.claude.mode).toBe('off');
  });
  it('a paid policy requires hard budget caps', () => {
    const r = Config.safeParse({ policy: 'free_first' });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/hard caps/);
    expect(
      Config.safeParse({ policy: 'free_first', budget: { per_night_usd: 1, total_usd: 5 } })
        .success,
    ).toBe(true);
  });
  it('mode C refuses without the explicit risk flag', () => {
    const r = Config.safeParse({
      policy: 'paid_first',
      budget: { per_night_usd: 1, total_usd: 5 },
      claude: { mode: 'actions' },
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/i-accept-the-risk/);
  });
  it('claude mode with free_only is a contradiction', () => {
    expect(Config.safeParse({ claude: { mode: 'local' } }).success).toBe(false);
  });
  it('rejects bad times and zones', () => {
    expect(Config.safeParse({ schedule: { stop_before: '7am' } }).success).toBe(false);
    expect(Config.safeParse({ schedule: { timezone: 'Mars/Base' } }).success).toBe(false);
  });
});

describe('stories', () => {
  const hash = 'sha256:' + '0'.repeat(64);
  it('validates ids, dependencies and cycles', () => {
    expect(
      Stories.safeParse({ spec_hash: hash, stories: [story('S01', { depends_on: ['S09'] })] })
        .success,
    ).toBe(false);
    expect(
      Stories.safeParse({ spec_hash: hash, stories: [story('S01'), story('S01')] }).success,
    ).toBe(false);
    const cyc = [story('S01', { depends_on: ['S02'] }), story('S02', { depends_on: ['S01'] })];
    expect(findCycle(cyc)).toEqual(['S01', 'S02', 'S01']);
    expect(Stories.safeParse({ spec_hash: hash, stories: cyc }).success).toBe(false);
    expect(
      Stories.safeParse({ spec_hash: hash, stories: [story('S01', { acceptance: [] })] }).success,
    ).toBe(false);
  });

  it('resumes an in_progress story first (killed run)', () => {
    const ss = [story('S01'), story('S02', { status: 'in_progress' })];
    expect(nextStory(ss)?.id).toBe('S02');
  });

  it('respects dependencies', () => {
    const ss = [story('S01', { depends_on: ['S02'] }), story('S02')];
    expect(nextStory(ss)?.id).toBe('S02');
  });

  it('a parked story does not block independent stories', () => {
    const ss = [
      story('S01', { status: 'parked' }),
      story('S02', { depends_on: ['S01'] }),
      story('S03'),
    ];
    expect(nextStory(ss)?.id).toBe('S03');
    expect(blockedByParked(ss, ss[1]!)).toBe('S01');
    expect(progress(ss)).toMatchObject({ total: 3, parked: 1, blocked: 1, pending: 2 });
  });

  it('a split parent is done when all children pass', () => {
    const ss = [
      story('S01', { status: 'split' }),
      story('S01a', { status: 'passed', parent: 'S01' }),
      story('S01b', { status: 'passed', parent: 'S01' }),
      story('S02', { depends_on: ['S01'] }),
    ];
    expect(nextStory(ss)?.id).toBe('S02');
    expect(progress(ss).total).toBe(3);
  });

  it('returns null when nothing is runnable', () => {
    expect(nextStory([story('S01', { status: 'passed' })])).toBeNull();
  });
});
