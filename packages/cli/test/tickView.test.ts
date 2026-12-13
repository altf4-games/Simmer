import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { summaryStatus, TickView } from '../src/tui/tickView.ts';
import { makeTheme, stripAnsi } from '../src/tui/term.ts';

function sink(tty: boolean) {
  let text = '';
  const s = new Writable({
    write(chunk, _e, cb) {
      text += String(chunk);
      cb();
    },
  }) as unknown as NodeJS.WriteStream;
  Object.assign(s, { isTTY: tty, columns: 100 });
  return { s, text: () => text };
}

describe('run --local view', () => {
  it('maps publish summaries (as written by the live run) to glyph states', () => {
    expect(summaryStatus('S04 passed with groq/openai/gpt-oss-120b')).toBe('pass');
    expect(summaryStatus('S05: tests failed (2)')).toBe('fail');
    expect(summaryStatus('parking S05: every rung of the ladder failed')).toBe('park');
    expect(summaryStatus('S06: the model asked to park it (too big)')).toBe('park');
    expect(summaryStatus('S03: malformed (FILE src/count.js: does not exist)')).toBe('fail');
    expect(summaryStatus('S06: model call did not complete (HTTP 429)')).toBe('wait');
  });

  it('off a terminal prints only result lines, with no escape codes for cursor movement', async () => {
    const out = sink(false);
    let now = Date.parse('2026-12-13T17:30:00Z');
    const v = new TickView(makeTheme(0), 'Asia/Kolkata', out.s, () => now);
    const stage = v.attempt('S04', 'Read stdin', 'groq/openai/gpt-oss-120b', 'stronger_free', 3);
    stage('running the tests in the sandbox');
    now += 8000;
    v.result('S04 passed with groq/openai/gpt-oss-120b', now - 8000, 'groq/openai/gpt-oss-120b');
    await v.wait(now + 61_000, 'tpm has no headroom', async () => {
      now += 61_000;
    });
    v.close();
    const lines = out.text().trimEnd().split('\n');
    expect(lines).toEqual([
      '  ✓ 23:00  S04 passed with groq/openai/gpt-oss-120b  8s',
      '  ◔ 23:00  waited 1m: tpm has no headroom',
    ]);
    expect(out.text()).not.toContain('\x1b[');
  });

  it('on a terminal draws a live line, then leaves the result in the scrollback', () => {
    const out = sink(true);
    const now = Date.parse('2026-12-13T17:30:00Z');
    const v = new TickView(makeTheme(0), 'Asia/Kolkata', out.s, () => now);
    v.attempt('S05', 'Flags', 'groq/qwen/qwen3.8-27b', 'first', 0);
    v.result('S05: tests failed (1)', now, 'groq/qwen/qwen3.8-27b');
    v.close();
    const plain = stripAnsi(out.text());
    expect(plain).toContain('S05 Flags · qwen3.8-27b · first · asking the model');
    expect(plain).toContain('✗ 23:00  S05: tests failed (1)  qwen3.8-27b');
    expect(out.text()).toContain('\x1b[?25h'); // cursor restored
  });
});
