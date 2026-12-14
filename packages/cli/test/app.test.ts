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
