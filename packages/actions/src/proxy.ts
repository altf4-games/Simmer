import {
  actualUsd,
  admit,
  buildAnthropicRequest,
  buildOpenAiRequest,
  recoverToolPatch,
  checkBudget,
  type ChatMessage,
  type Config,
  estimateTokens,
  paidInputTokens,
  type Ledger,
  type ModelRef,
  parseAnthropicResponse,
  parseDailyRequests,
  parseOpenAiResponse,
  redactKeys,
  reserve,
  settle,
  type Usage,
  worstCaseUsd,
} from '@simmer/core';

/**
 * The key-holding call path. It is the only code that ever touches an LLM key, and it enforces
 * the ledger and the money budget BEFORE the request leaves the machine (CLAUDE.md §5b, §7).
 * The model has no tools here: its reply is returned as text and treated as data.
 */

export interface CallInput {
  ref: ModelRef;
  messages: ChatMessage[];
  maxTokens: number;
  key: string;
  ledger: Ledger;
  config: Config;
  night: string;
  story: string | null;
  now: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Extra substitution for base URLs with placeholders (Cloudflare account id). */
  accountId?: string;
}

export interface CallOutput {
  ok: boolean;
  /** Refused before sending: no request was made and nothing was spent. */
  refused: string | null;
  /** When a refused call could go through (ms), if waiting helps. */
  refusedUntil: number | null;
  /** The call ran into our own time limit. */
  timedOut: boolean;
  status: number;
  headers: Record<string, string>;
  /** Response body excerpt with any key redacted (for the ledger's 429 classification). */
  body: string;
  text: string | null;
  usage: Usage | null;
  usd: number;
  /** Reservation id written to the ledger before the call (paid kinds only). */
  reservation: string | null;
  error: string | null;
  /** Set when the answer came back as a tool call and was recovered as a patch. */
  recovered?: string | null;
}

const RATE_HEADER = /^(x-ratelimit-|anthropic-ratelimit-|retry-after$)/i;

export async function callModel(input: CallInput): Promise<CallOutput> {
  const { ref, config } = input;
  const base: CallOutput = {
    ok: false,
    refused: null,
    refusedUntil: null,
    timedOut: false,
    status: 0,
    headers: {},
    body: '',
    text: null,
    usage: null,
    usd: 0,
    reservation: null,
    error: null,
  };
  const refuse = (why: string, until: number | null = null): CallOutput => ({
    ...base,
    refused: why,
    refusedUntil: until,
  });

  if (ref.provider.compat === 'claude_code_cli')
    return refuse('claude_code_cli is not called through the HTTP proxy');
  if (config.policy === 'free_only' && ref.provider.kind !== 'free_api') {
    return refuse(`policy free_only: refusing ${ref.provider.kind} call to ${ref.key}`);
  }
  const promptTokens = input.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
  const worstTokens = promptTokens + input.maxTokens;
  const adm = admit(
    input.ledger,
    { provider: ref.provider, model: ref.model },
    { tokens: worstTokens },
    input.now,
  );
  if (!adm.ok) return refuse(`ledger refuses ${ref.key}: ${adm.reasons.join('; ')}`, adm.until);

  let reservation: string | null = null;
  let worst = 0;
  if (ref.provider.kind === 'paid_api') {
    const price = ref.model.price_usd_per_mtok;
    if (!price) return refuse(`${ref.key} has no recorded price; paid calls need one`);
    worst = worstCaseUsd(price, paidInputTokens(promptTokens), input.maxTokens);
    const d = checkBudget(
      input.ledger,
      config.budget,
      { night: input.night, story: input.story },
      worst,
    );
    if (!d.ok) return refuse(`budget: ${d.reason}`);
    reservation = `${input.night}-${input.story ?? 'none'}-${input.now}`;
    reserve(input.ledger, {
      id: reservation,
      at: new Date(input.now).toISOString(),
      provider: ref.provider.id,
      model: ref.model.id,
      story: input.story,
      night: input.night,
      usd: worst,
    });
  }

  const baseUrl = (ref.provider.base_url ?? '').replace(
    'ACCOUNT_ID',
    input.accountId ?? 'ACCOUNT_ID',
  );
  const spec =
    ref.provider.compat === 'anthropic'
      ? buildAnthropicRequest({
          baseUrl,
          apiKey: input.key,
          model: ref.model.id,
          messages: input.messages,
          maxTokens: input.maxTokens,
        })
      : buildOpenAiRequest({
          baseUrl,
          apiKey: input.key,
          model: ref.model.id,
          messages: input.messages,
          maxTokens: input.maxTokens,
          params: ref.model.request_params,
        });

  const f = input.fetchImpl ?? fetch;
  /** Settle the reservation and return what the ledger must count. */
  const settled = (usd: number): number => {
    if (reservation) settle(input.ledger, reservation, usd, new Date(input.now).toISOString());
    return reservation ? usd : 0;
  };
  let res: Response;
  let raw: string;
  try {
    res = await f(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body,
      signal: AbortSignal.timeout(input.timeoutMs ?? 240_000),
    });
    raw = await res.text();
  } catch (e) {
    // The provider may have done (and billed) the work before the connection broke or timed out:
    // count the worst case, or a flaky network would be a way around the caps.
    return {
      ...base,
      reservation,
      usd: settled(worst),
      status: 0,
      timedOut: (e as Error).name === 'TimeoutError',
      error: redactKeys(`request failed: ${(e as Error).message}`, { knownSecrets: [input.key] }),
    };
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (RATE_HEADER.test(k)) headers[k.toLowerCase()] = v;
  });
  const body = redactKeys(raw, { knownSecrets: [input.key] });
  const parsed =
    ref.provider.compat === 'anthropic' ? parseAnthropicResponse(raw) : parseOpenAiResponse(raw);
  // Actual usage when known. A request turned away before any work (4xx, or 503/529 overload)
  // costs nothing; anything else without a usage readout counts as the worst case.
  const turnedAway =
    (res.status >= 400 && res.status < 500) || res.status === 503 || res.status === 529;
  const price = ref.model.price_usd_per_mtok;
  const usd = settled(
    parsed.usage && price
      ? actualUsd(price, parsed.usage.input, parsed.usage.output)
      : turnedAway
        ? 0
        : worst,
  );
  // A patch sent as a tool call (gpt-oss's built-in apply_patch) is still the model's answer.
  // Groq reports it as HTTP 400 tool_use_failed; the generation happened and used quota, so it is
  // treated as a completed call and marked as recovered.
  const recovered =
    ref.provider.compat !== 'anthropic' && !parsed.text?.trim() ? recoverToolPatch(raw) : null;
  const text = recovered ?? parsed.text;
  return {
    ...base,
    ok: res.ok || recovered !== null,
    status: recovered !== null && res.status === 400 ? 200 : res.status,
    recovered: recovered !== null ? `tool call (HTTP ${res.status})` : null,
    headers,
    body: body.slice(0, 4000),
    text: text === null ? null : redactKeys(text, { knownSecrets: [input.key] }),
    usage: parsed.usage,
    usd,
    reservation,
  };
}

/**
 * OpenRouter's `/key` endpoint: how many free requests are left today, for the whole account.
 * Read in the generate job because it needs the key; only the three numbers leave it.
 */
export async function readDailyRequests(
  baseUrl: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ used: number; limit: number; remaining: number } | null> {
  try {
    const r = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/key`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    return r.ok ? parseDailyRequests(await r.text()) : null;
  } catch {
    return null; // a missing readout only means local counters are used
  }
}
