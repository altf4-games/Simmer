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
  type Ledger,
  type ModelRef,
  parseAnthropicResponse,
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
    status: 0,
    headers: {},
    body: '',
    text: null,
    usage: null,
    usd: 0,
    reservation: null,
    error: null,
  };
  const refuse = (why: string): CallOutput => ({ ...base, refused: why });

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
  if (!adm.ok) return refuse(`ledger refuses ${ref.key}: ${adm.reasons.join('; ')}`);

  let reservation: string | null = null;
  if (ref.provider.kind === 'paid_api') {
    const price = ref.model.price_usd_per_mtok;
    if (!price) return refuse(`${ref.key} has no recorded price; paid calls need one`);
    const worst = worstCaseUsd(price, promptTokens, input.maxTokens);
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
  let res: Response;
  try {
    res = await f(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body,
      signal: AbortSignal.timeout(input.timeoutMs ?? 240_000),
    });
  } catch (e) {
    return {
      ...base,
      reservation,
      status: 0,
      error: redactKeys(`request failed: ${(e as Error).message}`, { knownSecrets: [input.key] }),
    };
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (RATE_HEADER.test(k)) headers[k.toLowerCase()] = v;
  });
  const raw = await res.text();
  const body = redactKeys(raw, { knownSecrets: [input.key] });
  const parsed =
    ref.provider.compat === 'anthropic' ? parseAnthropicResponse(raw) : parseOpenAiResponse(raw);
  let usd = 0;
  if (reservation && ref.model.price_usd_per_mtok) {
    // Settle at actual usage when known, else keep the worst case reserved.
    usd = parsed.usage
      ? actualUsd(ref.model.price_usd_per_mtok, parsed.usage.input, parsed.usage.output)
      : worstCaseUsd(ref.model.price_usd_per_mtok, promptTokens, input.maxTokens);
    settle(input.ledger, reservation, usd, new Date(input.now).toISOString());
  }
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
