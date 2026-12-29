import type { Signals } from '../registry/schema.ts';

/**
 * What an HTTP outcome means for routing. The distinctions matter:
 *  - rate_limited: wait for a reset, then retry the same model.
 *  - transient:    short backoff (upstream shared pool, 5xx, timeouts); our quota is fine.
 *  - too_large:    this request can never fit this model's per-minute or context limit; route
 *                  elsewhere or shrink it. Waiting does not help.
 *  - tier_removed: 402/403/404/model not found. Never retried as a rate limit.
 *  - auth:         key invalid or revoked; the user must act.
 */
export type OutcomeClass =
  'ok' | 'rate_limited' | 'transient' | 'too_large' | 'tier_removed' | 'auth' | 'bad_request';

const TOO_LARGE = [
  /request too large/i,
  /context[_ ]length[_ ]exceeded/i,
  /maximum context length/i,
  /prompt is too long/i,
  /input token count.*exceeds/i,
  /reduce (?:the length|your message size)/i,
];
const MODEL_GONE = [
  /model_not_found/i,
  /model .* does not exist/i,
  /is not found for API version/i,
  /no endpoints found/i,
  /model .* (?:has been|was) (?:deprecated|decommissioned|retired)/i,
  /"status"\s*:\s*"NOT_FOUND"/,
];
const UPSTREAM_TRANSIENT = [/upstream_provider_shared_pool/i, /temporarily rate-limited upstream/i];

export function classifyHttp(status: number, body: string, signals: Signals): OutcomeClass {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 0) return 'transient'; // no answer at all: offline, DNS, timeout
  if (status === 413) return 'too_large';
  // Groq's OTPM is a per-minute bucket on *expected* output (max_tokens): a 429 that says "too
  // large" on output tokens per minute clears within a minute (observed), so it is a wait.
  if (status === 429 && /output tokens per minute|\(OTPM\)/i.test(body)) return 'rate_limited';
  if (TOO_LARGE.some((r) => r.test(body)) && (status === 400 || status === 429)) return 'too_large';
  if (status === 401) return 'auth';
  if (signals.exhausted_http.includes(status) || status === 429) {
    if (UPSTREAM_TRANSIENT.some((r) => r.test(body))) return 'transient';
    return 'rate_limited';
  }
  if (signals.removed_http.includes(status)) return 'tier_removed';
  if (MODEL_GONE.some((r) => r.test(body))) return 'tier_removed';
  if (status === 408 || status === 409 || status >= 500) return 'transient';
  return 'bad_request';
}
