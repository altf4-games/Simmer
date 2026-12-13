import type { ChatMessage, HttpRequestSpec, Usage } from './types.ts';

export function buildOpenAiRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
}): HttpRequestSpec {
  return {
    url: `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`,
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      max_tokens: opts.maxTokens,
      temperature: opts.temperature ?? 0.2,
      stream: false,
    }),
  };
}

interface OpenAiResponse {
  choices?: {
    message?: { content?: string | null; reasoning?: string | null };
    finish_reason?: string;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export function parseOpenAiResponse(body: string): {
  text: string | null;
  usage: Usage | null;
  finish: string | null;
} {
  let j: OpenAiResponse;
  try {
    j = JSON.parse(body) as OpenAiResponse;
  } catch {
    return { text: null, usage: null, finish: null };
  }
  const choice = j.choices?.[0];
  const u = j.usage;
  const usage: Usage | null = u
    ? {
        input: u.prompt_tokens ?? 0,
        output: u.completion_tokens ?? 0,
        // Count the larger of total and input + output (Gemini adds thinking tokens to total).
        total: Math.max(u.total_tokens ?? 0, (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0)),
      }
    : null;
  return { text: choice?.message?.content ?? null, usage, finish: choice?.finish_reason ?? null };
}
