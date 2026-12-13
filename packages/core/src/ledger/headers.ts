import type { LimitName, Signals } from '../registry/schema.ts';
import { parseGoDuration } from '../time.ts';

export interface Readout {
  name: LimitName;
  limit: number | null;
  remaining: number;
  resetAt: number | null;
}

function lower(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

function num(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** OpenAI-style reset: a Go duration ("1m26.4s"), seconds, or an epoch / ISO timestamp. */
function parseOpenAiReset(v: string | undefined, now: number): number | null {
  if (v === undefined) return null;
  const d = parseGoDuration(v);
  if (d !== null) {
    // Large bare numbers are epoch seconds (some providers), not durations.
    if (/^\d{10}$/.test(v.trim())) return Number(v) * 1000;
    return now + d;
  }
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

const SUFFIX: Record<string, Record<string, LimitName>> = {
  requests: { minute: 'rpm', day: 'rpd' },
  tokens: { minute: 'tpm', day: 'tpd' },
};

/**
 * Parse rate-limit headers into readouts per limit name.
 * - openai style: `x-ratelimit-{limit,remaining,reset}-{requests,tokens}[-{minute,day}]`.
 *   Unsuffixed headers are mapped by `signals.remaining_*_is` (Groq: requests = rpd, tokens = tpm).
 * - anthropic style: `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-*`,
 *   RFC 3339 resets, per-minute limits.
 */
export function parseRateLimitHeaders(
  raw: Record<string, string>,
  signals: Signals,
  now: number,
): Readout[] {
  const h = lower(raw);
  const out: Readout[] = [];
  if (signals.header_style === 'openai') {
    for (const what of ['requests', 'tokens'] as const) {
      for (const suffix of ['', '-minute', '-day']) {
        const remaining = num(h[`x-ratelimit-remaining-${what}${suffix}`]);
        if (remaining === null) continue;
        const name: LimitName =
          suffix === ''
            ? what === 'requests'
              ? (signals.remaining_requests_is ?? 'rpm')
              : (signals.remaining_tokens_is ?? 'tpm')
            : (SUFFIX[what]?.[suffix.slice(1)] ?? (what === 'requests' ? 'rpm' : 'tpm'));
        out.push({
          name,
          limit: num(h[`x-ratelimit-limit-${what}${suffix}`]),
          remaining,
          resetAt: parseOpenAiReset(h[`x-ratelimit-reset-${what}${suffix}`], now),
        });
      }
    }
  } else if (signals.header_style === 'anthropic') {
    const map: [string, LimitName][] = [
      ['requests', 'rpm'],
      ['tokens', 'tpm'],
    ];
    for (const [what, name] of map) {
      const remaining = num(h[`anthropic-ratelimit-${what}-remaining`]);
      if (remaining === null) continue;
      const reset = h[`anthropic-ratelimit-${what}-reset`];
      out.push({
        name,
        limit: num(h[`anthropic-ratelimit-${what}-limit`]),
        remaining,
        resetAt: reset ? Date.parse(reset) || null : null,
      });
    }
    // Input/output token buckets are separate on Anthropic; the tightest wins for tpm.
    for (const what of ['input-tokens', 'output-tokens']) {
      const remaining = num(h[`anthropic-ratelimit-${what}-remaining`]);
      if (remaining === null) continue;
      const reset = h[`anthropic-ratelimit-${what}-reset`];
      const existing = out.find((r) => r.name === 'tpm');
      const candidate: Readout = {
        name: 'tpm',
        limit: num(h[`anthropic-ratelimit-${what}-limit`]),
        remaining,
        resetAt: reset ? Date.parse(reset) || null : null,
      };
      if (!existing) out.push(candidate);
      else if (candidate.remaining < existing.remaining) Object.assign(existing, candidate);
    }
  }
  return out;
}

/** Gemini puts `"retryDelay": "37s"` in a google.rpc.RetryInfo detail on 429. */
export function parseBodyRetryDelay(body: string, now: number): number | null {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? now + Number(m[1]) * 1000 : null;
}

/** Which window a 429 body says it hit, when it says so in words. */
export function bodyMentionsWindow(body: string): 'day' | 'minute' | 'month' | null {
  if (/per ?day|PerDay|daily|requests per day|RPD|TPD/i.test(body)) return 'day';
  if (/per ?minute|PerMinute|RPM|TPM/i.test(body)) return 'minute';
  if (/per ?month|monthly/i.test(body)) return 'month';
  return null;
}
