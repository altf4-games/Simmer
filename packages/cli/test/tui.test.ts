import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkspace } from '@simmer/actions';
import { parseRegistry, SHIPPED_REGISTRY } from '@simmer/core';
import { buildProgram } from '../src/main.ts';
import { buildDemo } from '../src/demo.ts';
import { events, statusJson } from '../src/commands/dash.ts';
import { completionScript, welcomeLines } from '../src/commands/welcome.ts';
import { box, duration, meter, relative } from '../src/tui/components.ts';
import { quotaRows, renderDashboard, type DashboardModel } from '../src/tui/dashboard.ts';
import {
  detectColorLevel,
  makeTheme,
  setTheme,
  stripAnsi,
  truncate,
  width,
  wrap,
} from '../src/tui/term.ts';

const plain = makeTheme(0, true);
const ascii = makeTheme(0, false);
const color = makeTheme(3, true);
const NOW = Date.parse('2026-12-13T21:40:00Z'); // 03:10 IST

function demoModel(over: Partial<DashboardModel> = {}): DashboardModel {
  const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-demo-')), 'repo'), NOW);
  const ws = loadWorkspace(dir, join(dir, 'simmer-build/state'), SHIPPED_REGISTRY);
  return {
    repo: 'you/habit-tracker',
    version: '0.1.0',
    config: ws.config,
    state: ws.state,
    stories: ws.stories!.stories,
    ledger: ws.ledger,
    registry: ws.registry,
    estimate: null,
    keys: ['groq'],
    now: NOW,
    ...over,
  };
}

describe('terminal basics', () => {
  it('honours NO_COLOR, FORCE_COLOR and dumb terminals', () => {
    expect(detectColorLevel({ NO_COLOR: '1', COLORTERM: 'truecolor' }, true)).toBe(0);
    expect(detectColorLevel({ COLORTERM: 'truecolor' }, false)).toBe(0);
    expect(detectColorLevel({ FORCE_COLOR: '3' }, false)).toBe(3);
    expect(detectColorLevel({ TERM: 'dumb' }, true)).toBe(0);
    expect(detectColorLevel({ TERM: 'xterm-256color' }, true)).toBe(2);
    expect(detectColorLevel({ COLORTERM: 'truecolor' }, true)).toBe(3);
  });

  it('measures display width: ANSI is zero, CJK and emoji are two, Devanagari marks are zero', () => {
    expect(width(color.pass('ok'))).toBe(2);
    expect(width('日本')).toBe(4);
    expect(width('🍲')).toBe(2);
    expect(width('नमस्ते')).toBe(width('नमस्ते'.replace(/[ा-्]/g, '')));
  });

  it('truncates by columns, keeps colour codes balanced', () => {
    expect(truncate('abcdefghij', 5)).toBe('abcd…');
    expect(truncate('short', 10)).toBe('short');
    const t = truncate(color.pass('abcdefghij'), 5);
    expect(stripAnsi(t)).toBe('abcd…');
    expect(t.endsWith('\x1b[0m')).toBe(true);
  });

  it('wraps on words', () => {
    expect(wrap('one two three four', 9)).toEqual(['one two', 'three', 'four']);
  });

  it('formats durations and relative times', () => {
    expect(duration(45_000)).toBe('45s');
    expect(duration(3 * 3600_000 + 12 * 60_000)).toBe('3h 12m');
    expect(duration(52 * 3600_000)).toBe('2d 4h');
    expect(relative(NOW + 21 * 60_000, NOW)).toBe('in 21m');
    expect(relative(NOW - 5 * 60_000, NOW)).toBe('5m ago');
  });
});

describe('components', () => {
  it('boxes are exactly the requested width on every line', () => {
    const lines = box(plain, ['hello', 'a much longer line that will need to be cut short here'], {
      width: 30,
      title: 'T',
      aside: 'v1',
    });
    for (const l of lines) expect(width(l)).toBe(30);
    expect(lines[0]).toMatch(/^╭─ T ─+ v1 ╮$/);
  });

  it('meters fill in eighths and fall back to ASCII', () => {
    expect(width(meter(plain, 0.5, 12))).toBe(12);
    expect(meter(plain, 1, 4)).toBe('████');
    expect(meter(plain, 0, 4)).toBe('░░░░');
    expect(meter(ascii, 0.5, 4)).toBe('##..');
    expect(meter(plain, null, 3)).toBe('┄┄┄');
  });
});

describe('dashboard', () => {
  it('shows the wait, every story with its state, quota and what needs the user', () => {
    const out = renderDashboard(plain, demoModel(), 92).join('\n');
    expect(out).toContain('Waiting for quota until 03:32');
    expect(out).toMatch(/✓ S01 +Project skeleton/);
    expect(out).toMatch(/✗ S05 +Streaks/);
    expect(out).toMatch(/◇ S07 +Weekly summary/);
    expect(out).toContain('Stories 4/9');
    expect(out).toMatch(/groq · gpt-oss-20b +░+ +back in/);
    expect(out).toContain('Needs you');
    expect(out).toContain('https://github.com/you/habit-tracker/pull/3');
  });

  it('says which quota rows Simmer will not use, and why', () => {
    const m = demoModel({ keys: ['groq', 'openrouter', 'gemini'] });
    m.config.privacy.private_code = true;
    const rows = quotaRows(plain, m);
    const or = rows.filter((r) => r.label.startsWith('openrouter'));
    expect(or.length).toBeGreaterThan(0);
    for (const r of or) {
      expect(r.note).toMatch(/not used: may train on your code/);
      expect(r.fraction).toBeNull();
    }
    const gem = rows.find((r) => r.label.startsWith('gemini'));
    expect(gem?.note).toMatch(/not used: (no key|may train)/);
    expect(rows.filter((r) => r.label.startsWith('gemini'))).toHaveLength(1);
    expect(rows.find((r) => r.label.startsWith('groq'))?.note).not.toMatch(/not used/);
  });

  it('never exceeds the terminal width', () => {
    for (const w of [60, 80, 120]) {
      for (const line of renderDashboard(plain, demoModel(), w))
        expect(width(line)).toBeLessThanOrEqual(w);
    }
  });

  it('works without Unicode', () => {
    const out = renderDashboard(ascii, demoModel(), 80).join('\n');
    expect(out).not.toMatch(/[╭✓✗◇█░]/);
    expect(out).toContain('+ S01');
  });

  it('says stopped and done when they are true', () => {
    const m = demoModel();
    m.state.kill_switch = { stopped: true, reason: 'simmer stop', at: new Date(NOW).toISOString() };
    expect(renderDashboard(plain, m, 80).join('\n')).toContain('Stopped');
    const d = demoModel();
    for (const s of d.stories) s.status = 'passed';
    expect(renderDashboard(plain, d, 80).join('\n')).toContain('Done');
  });

  it('status --json carries the same facts', () => {
    const j = statusJson(demoModel()) as {
      stories: { passed: number; total: number };
      current: string;
      needs_you: string[];
    };
    expect(j.stories).toMatchObject({ passed: 4, total: 9 });
    expect(j.current).toBe('S05');
    expect(j.needs_you).toHaveLength(1);
  });

  it('the timeline lists attempts and notes in time order', () => {
    const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-demo-')), 'repo'), NOW);
    const ev = events(loadWorkspace(dir, join(dir, 'simmer-build/state'), SHIPPED_REGISTRY));
    expect(ev.length).toBeGreaterThan(10);
    for (let i = 1; i < ev.length; i++) expect(ev[i]!.at).toBeGreaterThanOrEqual(ev[i - 1]!.at);
    expect(ev.some((e) => /S03 passed/.test(e.text))).toBe(true);
  });
});

describe('welcome and completion', () => {
  it('points at the next step', () => {
    setTheme(plain);
    const lines = welcomeLines('no_init', 80).join('\n');
    expect(lines).toContain('› simmer init');
    expect(lines).toContain('✓ cd your-repo');
    setTheme(null);
  });

  it('completion scripts list every visible command and no hidden ones', () => {
    const program = buildProgram();
    for (const sh of ['bash', 'zsh', 'fish']) {
      const s = completionScript(sh, program);
      for (const c of ['init', 'plan', 'watch', 'story', 'retry']) expect(s).toContain(c);
      expect(s).not.toMatch(/\baction\)/);
    }
    expect(() => completionScript('tcsh', program)).toThrow(/bash, zsh or fish/);
  });

  it('the registry used by the demo is the shipped one', () => {
    expect(parseRegistry(SHIPPED_REGISTRY).some((p) => p.id === 'groq')).toBe(true);
  });
});

import { readFileSync as readState, writeFileSync as writeState } from 'node:fs';
import { runRetry } from '../src/commands/dash.ts';

describe('simmer retry', () => {
  it('clears a wait that came from a blocked queue, and keeps a quota wait', () => {
    for (const [reason, cleared] of [
      ['sleeping until 2026-12-14T01:58:00.000Z: blocked: S08 depends on parked S07', true],
      ['tpm has no headroom until 2026-12-14T01:58:00.000Z', false],
    ] as const) {
      const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-retry-')), 'repo'), NOW);
      const p = join(dir, 'simmer-build/state/state.json');
      const st = JSON.parse(readState(p, 'utf8')) as Record<string, unknown>;
      st.next_wake = new Date(NOW + 3_600_000).toISOString();
      st.next_wake_reason = reason;
      writeState(p, JSON.stringify(st));
      runRetry({ cwd: dir, id: 'S07' });
      const after = JSON.parse(readState(p, 'utf8')) as { next_wake: string | null };
      expect(after.next_wake === null).toBe(cleared);
    }
  });
});

import { stopMessage } from '../src/commands/run.ts';

describe('run --local stop line', () => {
  it('says how to approve a plan locally, and does not repeat "stopped:"', () => {
    expect(
      stopMessage('stopped: awaiting approval: review the plan, then run `simmer start`'),
    ).toMatch(/start --no-dispatch/);
    expect(stopMessage('stopped: kill switch')).toBe('stopped: kill switch');
  });
});

import { latestNotes } from '../src/tui/dashboard.ts';

describe('needs-you notes', () => {
  it('lists a story once (its newest note) and repeated text once', () => {
    const n = (text: string) => ({ text });
    const out = latestNotes([
      n('S02 parked: the test may be wrong'),
      n('blocked: S03 depends on parked S02'),
      n('S02 parked: every rung failed'),
      n('blocked: S03 depends on parked S02'),
    ]).map((x) => x.text);
    expect(out).toEqual(['S02 parked: every rung failed', 'blocked: S03 depends on parked S02']);
  });
});

import { execFileSync as gitRun } from 'node:child_process';
import { ensureWorktrees } from '../src/repo.ts';

describe('a repository with no commits yet', () => {
  it('gets both Simmer branches without touching the default branch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simmer-empty-'));
    gitRun('git', ['init', '-q'], { cwd: dir });
    const p = ensureWorktrees(dir, { create: true });
    const branches = gitRun('git', ['branch', '--format=%(refname:short)'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(branches).toContain('simmer/state');
    expect(branches).toContain('simmer/work');
    // The user's own branch still has no commits: Simmer did not create one there.
    expect(() =>
      gitRun('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: dir, stdio: 'pipe' }),
    ).toThrow();
    expect(p.work).toContain('simmer-build');
  });
});

import { spawn as spawnProc } from 'node:child_process';
import { existsSync as exists } from 'node:fs';
import { runStop } from '../src/commands/control.ts';
import { runFiles, runningBuild } from '../src/commands/run.ts';

describe('simmer stop with a build running here', () => {
  it('asks the local build to stop between steps and leaves the state alone', async () => {
    const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-bg-')), 'repo'), NOW);
    // Stands in for `simmer run --local --events`: the liveness check looks for those words.
    const fake = spawnProc(process.execPath, [
      '-e',
      'setTimeout(() => {}, 30000)',
      'run',
      '--events',
    ]);
    try {
      const files = runFiles(dir);
      writeState(files.pid, String(fake.pid));
      expect(runningBuild(dir)).toBe(fake.pid);
      const before = readState(join(dir, 'simmer-build/state/state.json'), 'utf8');
      runStop({ cwd: dir, noPush: true });
      expect(exists(files.stop)).toBe(true);
      expect(readState(join(dir, 'simmer-build/state/state.json'), 'utf8')).toBe(before);
    } finally {
      fake.kill();
    }
  });

  it('ignores a stale pid file', () => {
    const dir = buildDemo(join(mkdtempSync(join(tmpdir(), 'simmer-bg-')), 'repo'), NOW);
    writeState(runFiles(dir).pid, '999999');
    expect(runningBuild(dir)).toBeNull();
  });
});

import { mkdirSync as mkd } from 'node:fs';
import { staleTests } from '../src/commands/plan.ts';

describe('re-planning', () => {
  it('finds the old plan test files the new plan does not have', () => {
    const work = mkdtempSync(join(tmpdir(), 'simmer-stale-'));
    mkd(join(work, 'tests/acceptance/sub'), { recursive: true });
    for (const f of ['s01.old.test.ts', 's01.new.test.ts', 'sub/s02.old.test.ts'])
      writeState(join(work, 'tests/acceptance', f), '');
    expect(staleTests(work, new Set(['tests/acceptance/s01.new.test.ts'])).sort()).toEqual([
      'tests/acceptance/s01.old.test.ts',
      'tests/acceptance/sub/s02.old.test.ts',
    ]);
  });
});
