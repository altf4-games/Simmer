import { describe, expect, it } from 'vitest';
import { edit, EMPTY, History, type LineState } from '../src/tui/input.ts';
import { matchSlash, parseSlash } from '../src/tui/slash.ts';
import { EventView, parseEvent, type RunEvent } from '../src/commands/run.ts';

const type = (st: LineState, s: string) =>
  Array.from(s).reduce<LineState>((a, ch) => edit(a, ch, { name: ch, sequence: ch }) ?? a, st);

describe('input line', () => {
  it('types, moves and deletes like a shell', () => {
    let st = type(EMPTY, 'plan a csv tool');
    expect(st).toEqual({ value: 'plan a csv tool', cursor: 15 });
    st = edit(st, undefined, { name: 'w', ctrl: true })!;
    expect(st.value).toBe('plan a csv ');
    st = edit(st, undefined, { name: 'a', ctrl: true })!;
    st = type(st, '/');
    expect(st).toEqual({ value: '/plan a csv ', cursor: 1 });
    st = edit(st, undefined, { name: 'backspace' })!;
    expect(st.value).toBe('plan a csv ');
    st = edit(st, undefined, { name: 'u', ctrl: true })!;
    expect(st.value).toBe('plan a csv ');
    st = edit(st, undefined, { name: 'k', ctrl: true })!;
    expect(st).toEqual({ value: '', cursor: 0 });
  });

  it('takes a paste in one go and drops newlines and control characters', () => {
    expect(edit(EMPTY, 'a\nb\x07c', {})).toEqual({ value: 'abc', cursor: 3 });
  });

  it('leaves Enter, Tab, Escape and arrows up/down to the app', () => {
    for (const name of ['return', 'tab', 'escape', 'up', 'down'])
      expect(edit(EMPTY, name === 'tab' ? '\t' : '', { name })).toBeNull();
  });

  it('counts emoji and other wide characters as one cursor step', () => {
    const st = type(EMPTY, 'ok👍');
    expect(st.cursor).toBe(3);
    expect(edit(st, undefined, { name: 'backspace' })!.value).toBe('ok');
  });
});

describe('history', () => {
  it('walks back and returns to what was being typed', () => {
    const h = new History();
    h.push('/status');
    h.push('/run');
    expect(h.up('draft')).toBe('/run');
    expect(h.up('/run')).toBe('/status');
    expect(h.up('/status')).toBeNull();
    expect(h.down()).toBe('/run');
    expect(h.down()).toBe('draft');
  });
});

describe('slash commands', () => {
  it('filters by prefix as you type', () => {
    expect(matchSlash('/st').map((s) => s.name)).toEqual(['stop', 'start', 'status', 'story']);
    expect(matchSlash('plan')).toEqual([]);
  });

  it('parses a command and its argument, with aliases for quit', () => {
    expect(parseSlash('/story s03')?.rest).toBe('s03');
    expect(parseSlash('/exit')?.cmd.name).toBe('quit');
    expect(parseSlash('/nope')).toBeNull();
  });

  it('maps to the same CLI commands, and asks for a missing story id', () => {
    expect(parseSlash('/story s03')!.cmd.argv!('s03')).toEqual(['story', 'S03']);
    expect(typeof parseSlash('/retry')!.cmd.argv!('')).toBe('string');
    expect(parseSlash('/start')!.cmd.argv!('')).toEqual(['start', '--no-dispatch']);
  });
});

describe('run --local --events', () => {
  it('streams events that round-trip, and ignores ordinary output', async () => {
    const lines: string[] = [];
    const v = new EventView((l) => lines.push(l));
    const stage = v.attempt('S01', 'Skeleton', 'groq/openai/gpt-oss-120b', 'first', 1);
    stage('running the tests in the sandbox');
    v.result('S01 passed', 1000, 'groq/openai/gpt-oss-120b');
    await v.wait(Date.now(), 'tpm', async () => undefined);
    const evs = lines.map(parseEvent).filter((e): e is RunEvent => e !== null);
    expect(evs.map((e) => e.ev)).toEqual(['attempt', 'stage', 'result', 'wait', 'waited']);
    expect(parseEvent('  ✓ all stories are done')).toBeNull();
    expect(parseEvent('{"ev":"result"}')).toBeNull();
  });
});

import { diffFrame, layout, parseMouse } from '../src/tui/screen.ts';

describe('full-window screen', () => {
  it('puts a short transcript at the top with the input right under it', () => {
    const l = layout(['a', 'b'], ['', 'box'], 10, 0);
    expect(l.frame).toEqual(['a', 'b', '', 'box']);
  });

  it('pins the input to the bottom and scrolls the transcript within the window', () => {
    const t = Array.from({ length: 50 }, (_, i) => `line ${i}`);
    expect(layout(t, ['box'], 5, 0).frame).toEqual([
      'line 46',
      'line 47',
      'line 48',
      'line 49',
      'box',
    ]);
    const up = layout(t, ['box'], 5, 10);
    expect(up.frame[0]).toBe('line 36');
    expect(up.below).toBe(10);
    // Cannot scroll past the top.
    expect(layout(t, ['box'], 5, 999).scroll).toBe(46);
  });

  it('rewrites only the rows that changed', () => {
    const out = diffFrame(['a', 'b', 'c'], ['a', 'B', 'c'], 3);
    expect(out).toBe('\x1b[2;1H\x1b[2KB');
    expect(diffFrame([], ['x'], 2)).toBe('\x1b[1;1H\x1b[2Kx\x1b[2;1H\x1b[2K');
  });

  it('takes wheel reports out of the input and counts them', () => {
    expect(parseMouse('\x1b[<64;10;5M\x1b[<64;10;5Mab\x1b[<65;1;1M')).toEqual({
      rest: 'ab',
      wheel: -1,
    });
    expect(parseMouse('\x1b[<0;3;4M')).toEqual({ rest: '', wheel: 0 });
  });
});

import { mkdirSync as mk, mkdtempSync as mkt, writeFileSync as wf } from 'node:fs';
import { tmpdir as tmp } from 'node:os';
import { join as pj } from 'node:path';
import { sleepUnlessStopped, stopFile } from '../src/commands/run.ts';

describe('waiting for quota', () => {
  it('ends early when a stop is asked for', async () => {
    const root = mkt(pj(tmp(), 'simmer-stopwait-'));
    mk(pj(root, 'simmer-build'));
    setTimeout(() => wf(stopFile(root), '1'), 50);
    const t0 = Date.now();
    await sleepUnlessStopped(60_000, root, 20);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('the local folder', () => {
  it('is visible: an old hidden .simmer folder is moved to simmer-build, worktrees and all', async () => {
    const { execFileSync } = await import('node:child_process');
    const { existsSync, readFileSync } = await import('node:fs');
    const { paths } = await import('../src/repo.ts');
    const root = mkt(pj(tmp(), 'simmer-move-'));
    const g = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'pipe' }).toString();
    g('init', '-q');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
    wf(pj(root, '.gitignore'), '.simmer/\n');
    g('worktree', 'add', '-q', '-b', 'simmer/work', pj(root, '.simmer/work'));
    const p = paths(root);
    expect(p.work).toBe(pj(root, 'simmer-build/work'));
    expect(existsSync(pj(root, '.simmer'))).toBe(false);
    expect(g('-C', p.work, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('simmer/work');
    expect(readFileSync(pj(root, '.gitignore'), 'utf8')).toContain('simmer-build/');
  });

  it('is not moved while a build is running from it', async () => {
    const { paths } = await import('../src/repo.ts');
    const root = mkt(pj(tmp(), 'simmer-busy-'));
    mk(pj(root, '.simmer'));
    wf(pj(root, '.simmer/run.pid'), String(process.pid));
    expect(paths(root).work).toBe(pj(root, '.simmer/work'));
  });
});

describe('commands on a build that runs on GitHub', () => {
  it('sync with GitHub first and push after (retry never reached the ticks before)', async () => {
    const { execFileSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const { syncWithOrigin, pushState } = await import('../src/repo.ts');
    const base = mkt(pj(tmp(), 'simmer-sync-'));
    const run = (cwd: string, ...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
        cwd,
        stdio: 'pipe',
      }).toString();
    run(base, 'init', '-q', '--bare', 'origin.git');
    const root = pj(base, 'repo');
    run(base, 'clone', '-q', pj(base, 'origin.git'), 'repo');
    run(root, 'commit', '-q', '--allow-empty', '-m', 'init');
    run(root, 'push', '-q', 'origin', 'HEAD:main');
    run(root, 'branch', 'simmer/state');
    run(root, 'push', '-q', 'origin', 'simmer/state');
    const state = pj(root, 'simmer-build/state');
    run(root, 'worktree', 'add', '-q', state, 'simmer/state');
    // A tick on GitHub writes the state...
    const other = pj(base, 'tick');
    run(base, 'clone', '-q', '-b', 'simmer/state', pj(base, 'origin.git'), 'tick');
    wf(pj(other, 'stories.json'), 'from the tick\n');
    run(other, 'add', '-A');
    run(other, 'commit', '-q', '-m', 'tick');
    run(other, 'push', '-q', 'origin', 'simmer/state');
    // ...while this machine made its own commit (the old stop/resume that never pushed).
    wf(pj(state, 'local.txt'), 'stale\n');
    run(state, 'add', '-A');
    run(state, 'commit', '-q', '-m', 'local');
    run(root, 'fetch', '-q', 'origin');
    syncWithOrigin(root, state, 'simmer/state');
    expect(readFileSync(pj(state, 'stories.json'), 'utf8')).toBe('from the tick\n');
    expect(run(root, 'branch', '--list', 'simmer/state-local-*')).toMatch(/simmer\/state-local-/);
    // A command's change now reaches GitHub.
    wf(pj(state, 'stories.json'), 'retried\n');
    run(state, 'commit', '-q', '-am', 'retry');
    expect(pushState(root)).toBe(true);
    expect(run(pj(base, 'origin.git'), 'show', 'simmer/state:stories.json')).toBe('retried\n');
  });
});
