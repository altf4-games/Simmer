import { describe, expect, it } from 'vitest';
import {
  buildAnthropicRequest,
  buildOpenAiRequest,
  claudeArgs,
  nextProbeAt,
  parseAnthropicResponse,
  parseClaudeJson,
  parseClaudeLimit,
  parseOpenAiResponse,
  versionAtLeast,
} from '../src/providers/index.ts';
import { fixture } from './helpers.ts';

describe('openai-compatible', () => {
  it('builds a chat request without leaking the key into the body', () => {
    const r = buildOpenAiRequest({
      baseUrl: 'https://api.groq.com/openai/v1/',
      apiKey: 'k-123',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 100,
    });
    expect(r.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(r.headers.authorization).toBe('Bearer k-123');
    expect(r.body).not.toContain('k-123');
    expect(JSON.parse(r.body)).toMatchObject({ model: 'm', max_tokens: 100 });
  });
  it('parses captured Groq and Gemini responses', () => {
    const g = parseOpenAiResponse(fixture('groq/chat-ok').body_excerpt.replace(/,"usage".*$/, '}'));
    expect(g.finish).toBe('length');
    const gem = parseOpenAiResponse(fixture('gemini/chat-ok').body_excerpt);
    expect(gem.usage).toEqual({ input: 8, output: 0, total: 13 });
  });
  it('tolerates non-JSON', () =>
    expect(parseOpenAiResponse('<html>')).toEqual({ text: null, usage: null, finish: null }));
});

describe('anthropic', () => {
  it('moves system messages to the top-level field and uses x-api-key', () => {
    const r = buildAnthropicRequest({
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'a',
      model: 'claude-sonnet-5-5',
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
      ],
      maxTokens: 50,
    });
    const b = JSON.parse(r.body);
    expect(b.system).toBe('S');
    expect(b.messages).toEqual([{ role: 'user', content: 'U' }]);
    // Current Claude models answer HTTP 400 to any sampling parameter.
    for (const k of ['temperature', 'top_p', 'top_k']) expect(b).not.toHaveProperty(k);
    expect(r.headers['x-api-key']).toBe('a');
    expect(r.headers['anthropic-version']).toBe('2023-06-01');
  });
  it('parses text and usage including cache tokens', () => {
    const p = parseAnthropicResponse(
      JSON.stringify({
        content: [{ type: 'text', text: 'hi' }],
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 },
        stop_reason: 'end_turn',
      }),
    );
    expect(p).toEqual({
      text: 'hi',
      usage: { input: 12, output: 5, total: 17 },
      finish: 'end_turn',
    });
  });
});

describe('claude code cli', () => {
  it('args: print mode, restricted tools, no shell/web/MCP, prompt last', () => {
    const a = claudeArgs({ prompt: 'do it' });
    expect(a[0]).toBe('-p');
    expect(a).toContain('--restricted');
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Edit,Write,Glob,Grep');
    expect(a[a.indexOf('--disallowed-tools') + 1]).toContain('Bash');
    expect(a[a.indexOf('--disallowed-tools') + 1]).toContain('WebFetch');
    expect(a).toContain('--strict-mcp-config');
    expect(a[a.length - 1]).toBe('do it');
    expect(a).not.toContain('--dangerously-skip-permissions');
  });
  it('version check', () => {
    expect(versionAtLeast('2.1.346', '2.1.128')).toBe(true);
    expect(versionAtLeast('2.1.99', '2.1.128')).toBe(false);
    expect(versionAtLeast('3.0.0', '2.1.128')).toBe(true);
  });
  it('parses json output defensively', () => {
    expect(
      parseClaudeJson('noise\n{"type":"result","result":"ok","is_error":false}\n'),
    ).toMatchObject({ result: 'ok', isError: false });
    expect(parseClaudeJson('not json')).toEqual({ result: null, isError: false, raw: null });
  });
});

describe('Claude limit messages (wording UNVERIFIED: several shapes and zones)', () => {
  // Sunday 2026-12-13 18:30 UTC = Monday 00:00 IST.
  const now = Date.parse('2026-12-13T18:00:00Z'); // 23:30 IST Sunday
  const tz = 'Asia/Kolkata';
  it('session limit with a clock time: next occurrence in the user zone', () => {
    const e = parseClaudeLimit("You've hit your session limit · resets 3:45pm", now, tz);
    expect(e).toMatchObject({ scope: 'session', resetAt: Date.parse('2026-12-14T10:15:00Z') });
  });
  it('weekly limit with a weekday', () => {
    const e = parseClaudeLimit("You've hit your weekly limit · resets Mon 12:00am", now, tz);
    // Next Monday 00:00 IST is 30 minutes away.
    expect(e).toMatchObject({ scope: 'weekly', resetAt: Date.parse('2026-12-13T18:30:00Z') });
  });
  it('explicit zone in parentheses wins', () => {
    const e = parseClaudeLimit(
      'Claude usage limit reached. Your limit will reset at 3pm (America/Los_Angeles).',
      now,
      tz,
    );
    expect(e?.resetAt).toBe(Date.parse('2026-12-13T23:00:00Z'));
  });
  it('5-hour wording and curly apostrophes', () => {
    expect(parseClaudeLimit('5-hour limit reached ∙ resets 3am', now, tz)).toMatchObject({
      scope: 'session',
    });
    expect(parseClaudeLimit('You’ve hit your session limit · resets 1am', now, tz)?.resetAt).toBe(
      Date.parse('2026-12-13T19:30:00Z'),
    );
  });
  it('legacy epoch form', () => {
    expect(parseClaudeLimit('Claude AI usage limit reached|1797190000', now, tz)?.resetAt).toBe(
      1797190000_000,
    );
  });
  it('a month and day', () => {
    expect(
      parseClaudeLimit("You've hit your weekly limit · resets Dec 18, 9am", now, tz)?.resetAt,
    ).toBe(Date.parse('2026-12-18T03:30:00Z'));
  });
  it('unparseable reset falls back to null (caller probes)', () => {
    expect(
      parseClaudeLimit("You've hit your session limit. Try again later.", now, tz),
    ).toMatchObject({ scope: 'session', resetAt: null });
  });
  it('ordinary output is not a limit', () => {
    expect(
      parseClaudeLimit('All tests passed. The session limit setting was updated.', now, tz),
    ).toBeNull();
  });
  it('probes are 15 to 30 minutes apart', () => {
    expect(nextProbeAt(0, () => 0)).toBe(15 * 60_000);
    expect(nextProbeAt(0, () => 0.9999)).toBeLessThan(30 * 60_000);
  });
});
