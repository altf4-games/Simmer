import type { ChatMessage, HttpRequestSpec, Usage } from './types.ts';

/**
 * Anthropic Messages API. The system prompt is a top-level field, not a message. No sampling
 * parameters: current Claude models answer HTTP 400 to `temperature` (migration guide, 2026-12-29).
 */
export function buildAnthropicRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
}): HttpRequestSpec {
  const system = opts.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const messages = opts.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: m.content }));
  return {
    url: `${opts.baseUrl.replace(/\/+$/, '')}/messages`,
    method: 'POST',
    headers: {
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: opts.maxTokens,
      ...(system ? { system } : {}),
      messages,
    }),
  };
}

interface AnthropicResponse {
  content?: { type: string; text?: string }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
  stop_reason?: string;
}

export function parseAnthropicResponse(body: string): {
  text: string | null;
  usage: Usage | null;
  finish: string | null;
} {
  let j: AnthropicResponse;
  try {
    j = JSON.parse(body) as AnthropicResponse;
  } catch {
    return { text: null, usage: null, finish: null };
  }
  const text = (j.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
  const u = j.usage;
  const input =
    (u?.input_tokens ?? 0) +
    (u?.cache_creation_input_tokens ?? 0) +
    (u?.cache_read_input_tokens ?? 0);
  const output = u?.output_tokens ?? 0;
  return {
    text: text || null,
    usage: u ? { input, output, total: input + output } : null,
    finish: j.stop_reason ?? null,
  };
}
