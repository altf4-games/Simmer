import type { ChatMessage, HttpRequestSpec, Usage } from './types.ts';

export function buildOpenAiRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  /** Allowlisted extras from the registry (see ModelEntry.request_params). */
  params?: Record<string, string | number>;
}): HttpRequestSpec {
  return {
    url: `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`,
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...opts.params,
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

/**
 * gpt-oss models sometimes "call" their built-in apply_patch tool even though no tools were
 * offered. Groq then answers HTTP 400 code tool_use_failed with the attempted call in
 * `failed_generation` (seen live 2026-12-13); other servers return it as message.tool_calls.
 * Returns the patch text, or null when the body is anything else.
 */
export function recoverToolPatch(body: string): string | null {
  let j: {
    error?: { code?: string; failed_generation?: string };
    choices?: {
      message?: { tool_calls?: { function?: { name?: string; arguments?: string } }[] };
    }[];
  };
  try {
    j = JSON.parse(body) as typeof j;
  } catch {
    return null;
  }
  const calls: { name?: string; args?: unknown }[] = [];
  if (j.error?.code === 'tool_use_failed' && j.error.failed_generation) {
    try {
      const g = JSON.parse(j.error.failed_generation) as { name?: string; arguments?: unknown };
      calls.push({ name: g.name, args: g.arguments });
    } catch {
      return null;
    }
  }
  for (const c of j.choices?.[0]?.message?.tool_calls ?? []) {
    let args: unknown = c.function?.arguments;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        /* leave as string */
      }
    }
    calls.push({ name: c.function?.name, args });
  }
  for (const c of calls) {
    if (!/apply_patch$/.test(c.name ?? '')) continue;
    const a = c.args as { patch?: unknown; input?: unknown } | string | undefined;
    const patch = typeof a === 'string' ? a : (a?.patch ?? a?.input);
    if (typeof patch === 'string' && patch.includes('*** Begin Patch')) return patch;
  }
  return null;
}
