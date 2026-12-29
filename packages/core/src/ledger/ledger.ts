import { limitsFor, type LimitSpec, type Window } from '../registry/limits.ts';
import type { LimitName, ModelEntry, ProviderEntry } from '../registry/schema.ts';
import { iso, nextMidnight, nextMonthStart, parseRetryAfter } from '../time.ts';
import { classifyHttp, type OutcomeClass } from './classify.ts';
import { bodyMentionsWindow, parseBodyRetryDelay, parseRateLimitHeaders } from './headers.ts';
import type { Ledger, LedgerRow, WindowState } from './schema.ts';

/** A random source in [0, 1). Injected so backoff jitter stays testable. */
export type Rng = () => number;

export interface ModelHandle {
  provider: ProviderEntry;
  model: ModelEntry;
  scopeKey?: string;
}

export interface RequestShape {
  /** Worst-case tokens this request may consume (input + max output). */
  tokens: number;
}

// ---------------------------------------------------------------------------------------------
// Row access

export function rowKey(provider: string, model: string, scopeKey = 'default'): string {
  return `${provider}|${model}|${scopeKey}`;
}

export function findRow(ledger: Ledger, h: ModelHandle): LedgerRow | undefined {
  const scope = h.scopeKey ?? 'default';
  return ledger.rows.find(
    (r) => r.provider === h.provider.id && r.model === h.model.id && r.scope_key === scope,
  );
}

/** Returns the row, creating it in `ledger` if missing. Mutates `ledger`. */
export function ensureRow(ledger: Ledger, h: ModelHandle, now: number): LedgerRow {
  const existing = findRow(ledger, h);
  if (existing) return existing;
  const row: LedgerRow = {
    provider: h.provider.id,
    model: h.model.id,
    scope_key: h.scopeKey ?? 'default',
    limits_seen: {},
    windows: {},
    header_readouts: {},
    exhausted_until: null,
    exhausted_reason: null,
    consecutive_429: 0,
    consecutive_transient: 0,
    last_header_snapshot: null,
    last_429_body_excerpt: null,
    status: 'ok',
    removal_hits: [],
    first_seen: iso(now),
    last_ok: null,
  };
  ledger.rows.push(row);
  return row;
}

// ---------------------------------------------------------------------------------------------
// Effective limits: learned values override registry priors.

export function effectiveLimits(h: ModelHandle, row: LedgerRow | undefined): LimitSpec[] {
  const prior = limitsFor(h.provider, h.model);
  const byName = new Map<LimitName, LimitSpec>(prior.map((l) => [l.name, l]));
  for (const [rawName, seen] of Object.entries(row?.limits_seen ?? {})) {
    const name = rawName as LimitName;
    if (!seen) continue;
    const p = byName.get(name);
    if (p) byName.set(name, { ...p, size: seen.size });
    else {
      // A limit we learned but the registry did not list: build it from the provider defaults.
      const synthetic = limitsFor(h.provider, { ...h.model, limits: { [name]: seen.size } });
      const s = synthetic[0];
      if (s) byName.set(name, s);
    }
  }
  return [...byName.values()];
}

// ---------------------------------------------------------------------------------------------
// Windows

/** When the fixed window containing `start` ends. `null` for one-time allowances. */
export function fixedWindowEnd(w: Window, start: number): number | null {
  switch (w.kind) {
    case 'fixed_daily_tz':
      return nextMidnight(start, w.tz);
    case 'monthly':
      return nextMonthStart(start, w.tz);
    case 'one_time':
      return null;
    default:
      return null;
  }
}

function isSliding(w: Window): w is Extract<Window, { kind: 'rolling' | 'continuous' }> {
  return w.kind === 'rolling' || w.kind === 'continuous';
}

/** Usage within the current window, after rolling fixed windows over and pruning old events. */
export function usedNow(state: WindowState | undefined, w: Window, now: number): number {
  if (!state) return 0;
  if (isSliding(w)) {
    const from = now - w.ms;
    return state.events.reduce((s, e) => (Date.parse(e.at) > from ? s + e.amount : s), 0);
  }
  if (state.window_start === null) return 0;
  const end = fixedWindowEnd(w, Date.parse(state.window_start));
  if (end !== null && now >= end) return 0;
  return state.used;
}

function amountFor(l: LimitSpec, req: RequestShape): number {
  return l.unit === 'tokens' ? req.tokens : l.unit === 'requests' ? 1 : 0;
}

/** Earliest instant at which `need` more units fit in this window, or null if never. */
function whenFits(
  l: LimitSpec,
  state: WindowState | undefined,
  need: number,
  now: number,
): number | null {
  if (need > l.size) return null;
  const used = usedNow(state, l.window, now);
  if (used + need <= l.size) return now;
  if (isSliding(l.window)) {
    // Walk events oldest first until enough would have aged out.
    const ms = l.window.ms;
    const events = (state?.events ?? [])
      .map((e) => ({ at: Date.parse(e.at), amount: e.amount }))
      .filter((e) => e.at > now - ms)
      .sort((a, b) => a.at - b.at);
    let freed = 0;
    for (const e of events) {
      freed += e.amount;
      if (used - freed + need <= l.size) return e.at + ms;
    }
    return now + ms;
  }
  if (!state?.window_start) return now;
  return fixedWindowEnd(l.window, Date.parse(state.window_start));
}

// ---------------------------------------------------------------------------------------------
// Admission

export type Admission =
  | { ok: true }
  | {
      ok: false;
      /** wait: retry at `until`. too_large: never fits this model. removed: tier gone. */
      kind: 'wait' | 'too_large' | 'removed';
      until: number | null;
      reasons: string[];
    };

/**
 * Is this request allowed now? Every applicable limit must have headroom (CLAUDE.md §5).
 * Header readouts are trusted over local counts while they are fresh.
 */
export function admit(ledger: Ledger, h: ModelHandle, req: RequestShape, now: number): Admission {
  const row = findRow(ledger, h);
  if (row?.status === 'removed_suspected') {
    return {
      ok: false,
      kind: 'removed',
      until: null,
      reasons: [`${h.provider.id}/${h.model.id} looks removed from the free tier`],
    };
  }
  if (h.model.context_tokens !== null && req.tokens > h.model.context_tokens) {
    return {
      ok: false,
      kind: 'too_large',
      until: null,
      reasons: [
        `request of ${req.tokens} tokens exceeds the ${h.model.context_tokens}-token context`,
      ],
    };
  }
  const reasons: string[] = [];
  let until = now;
  if (h.provider.kind === 'agent_subscription') {
    // Session (5-hour) and weekly limits are observed from limit messages, not counted.
    const sub = ledger.subscription;
    for (const [at, what] of [
      [sub.weekly_exhausted_until, 'weekly limit'],
      [sub.session_exhausted_until, 'session limit'],
    ] as const) {
      if (at && Date.parse(at) > now) {
        until = Math.max(until, Date.parse(at));
        reasons.push(`Claude ${what} until ${at}`);
      }
    }
  }
  if (row?.exhausted_until && Date.parse(row.exhausted_until) > now) {
    until = Math.max(until, Date.parse(row.exhausted_until));
    reasons.push(row.exhausted_reason ?? 'rate limited');
  }
  for (const l of effectiveLimits(h, row)) {
    const need = amountFor(l, req);
    if (need === 0) continue;
    if (need > l.size) {
      return {
        ok: false,
        kind: 'too_large',
        until: null,
        reasons: [
          `request needs ${need} ${l.unit} but ${l.name} is ${l.size}; it can never fit this model`,
        ],
      };
    }
    const fits = whenFits(l, row?.windows[l.name], need, now);
    if (fits === null) {
      return {
        ok: false,
        kind: 'wait',
        until: null,
        reasons: [`${l.name} allowance is used up and does not reset`],
      };
    }
    if (fits > now) {
      until = Math.max(until, fits);
      reasons.push(`${l.name} has no headroom until ${iso(fits)}`);
    }
    const ro = row?.header_readouts[l.name];
    if (ro && ro.reset_at && Date.parse(ro.reset_at) > now && ro.remaining < need) {
      until = Math.max(until, Date.parse(ro.reset_at));
      reasons.push(`provider reports ${ro.remaining} ${l.name} remaining until ${ro.reset_at}`);
    }
  }
  if (until > now) return { ok: false, kind: 'wait', until, reasons };
  return { ok: true };
}

/** Remaining units of a limit right now (registry or learned size minus local count). */
export function remaining(
  ledger: Ledger,
  h: ModelHandle,
  name: LimitName,
  now: number,
): number | null {
  const row = findRow(ledger, h);
  const l = effectiveLimits(h, row).find((x) => x.name === name);
  if (!l) return null;
  let r = l.size - usedNow(row?.windows[name], l.window, now);
  const ro = row?.header_readouts[name];
  if (ro && (!ro.reset_at || Date.parse(ro.reset_at) > now)) r = Math.min(r, ro.remaining);
  return Math.max(0, r);
}

// ---------------------------------------------------------------------------------------------
// Recording outcomes

export interface HttpOutcome {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Tokens actually consumed, from the response `usage` (total_tokens). */
  tokensUsed?: number;
}

export interface RecordResult {
  outcome: OutcomeClass;
  exhaustedUntil: number | null;
  /** True when this hit moved the row to removed_suspected. */
  newlyRemoved: boolean;
  message: string;
}

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;

/** How long a model rests after a request it will not take, so another model gets the story. */
const REJECTED_REST_MS = 15 * 60_000;
/** Short enough that a replaced key is picked up the same night. */
const AUTH_REST_MS = 3600_000;

/** Take a model out of routing until `at`, never shortening a longer wait. */
function rest(row: LedgerRow, at: number, why: string): void {
  if (row.exhausted_until && Date.parse(row.exhausted_until) >= at) return;
  row.exhausted_until = iso(at);
  row.exhausted_reason = why;
}

/** The key-holding proxy refused before sending because a limit has no headroom until `until`. */
export function recordRefusedUntil(
  ledger: Ledger,
  h: ModelHandle,
  until: number,
  why: string,
  now: number,
): void {
  rest(ensureRow(ledger, h, now), until, why);
}

function backoff(attempt: number, rng: Rng): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  // Full jitter in [exp/2, exp].
  return Math.round(exp / 2 + (rng() * exp) / 2);
}

function bump(row: LedgerRow, l: LimitSpec, amount: number, now: number): void {
  const st: WindowState = row.windows[l.name] ?? { window_start: null, used: 0, events: [] };
  if (isSliding(l.window)) {
    const from = now - l.window.ms;
    st.events = st.events.filter((e) => Date.parse(e.at) > from);
    if (amount > 0) st.events.push({ at: iso(now), amount });
  } else {
    const end = st.window_start ? fixedWindowEnd(l.window, Date.parse(st.window_start)) : null;
    if (st.window_start === null || (end !== null && now >= end)) {
      st.window_start = iso(now);
      st.used = 0;
    }
    st.used += amount;
  }
  row.windows[l.name] = st;
}

function utcDate(now: number): string {
  return iso(now).slice(0, 10);
}

/**
 * Apply one HTTP outcome to the ledger. Mutates `ledger`. Never throws on odd input:
 * unknown shapes degrade to conservative backoff.
 */
export function recordHttp(
  ledger: Ledger,
  h: ModelHandle,
  res: HttpOutcome,
  now: number,
  rng: Rng,
): RecordResult {
  const row = ensureRow(ledger, h, now);
  const outcome = classifyHttp(res.status, res.body, h.provider.signals);
  const limits = trackedLimits(h, row);

  // Header readouts and learned limit sizes, whatever the status.
  const readouts = parseRateLimitHeaders(res.headers, h.provider.signals, now);
  if (readouts.length) row.last_header_snapshot = pickRateHeaders(res.headers);
  for (const r of readouts) {
    row.header_readouts[r.name] = {
      limit: r.limit,
      remaining: r.remaining,
      reset_at: r.resetAt === null ? null : iso(r.resetAt),
      at: iso(now),
    };
    if (r.limit !== null)
      row.limits_seen[r.name] = { size: r.limit, source: 'header', at: iso(now) };
  }

  const pid = `${h.provider.id}/${h.model.id}`;
  switch (outcome) {
    case 'ok': {
      for (const l of limits)
        bump(
          row,
          l,
          l.unit === 'tokens' ? (res.tokensUsed ?? 0) : l.unit === 'requests' ? 1 : 0,
          now,
        );
      row.last_ok = iso(now);
      row.consecutive_429 = 0;
      row.consecutive_transient = 0;
      if (row.exhausted_until && Date.parse(row.exhausted_until) <= now) {
        row.exhausted_until = null;
        row.exhausted_reason = null;
      }
      if (row.status === 'degraded') row.status = 'ok';
      return { outcome, exhaustedUntil: null, newlyRemoved: false, message: `${pid}: ok` };
    }
    case 'rate_limited': {
      // A rejected request still counts against request-per-period limits on most providers.
      for (const l of limits) if (l.unit === 'requests') bump(row, l, 1, now);
      row.consecutive_429 += 1;
      row.last_429_body_excerpt = res.body.slice(0, 500);
      const until = rateLimitUntil(row, limits, res, now, rng);
      learnFrom429(row, limits, res.body, now);
      row.exhausted_until = iso(until.at);
      row.exhausted_reason = until.why;
      return {
        outcome,
        exhaustedUntil: until.at,
        newlyRemoved: false,
        message: `${pid}: rate limited, ${until.why}; next try ${iso(until.at)}`,
      };
    }
    case 'transient': {
      row.consecutive_transient += 1;
      const retry = parseRetryAfter(res.headers['retry-after'] ?? res.headers['Retry-After'], now);
      const at = retry ?? now + Math.round(backoff(row.consecutive_transient, rng) / 3);
      row.exhausted_until = iso(at);
      row.exhausted_reason =
        res.status === 0 ? 'no answer from the provider' : `transient error HTTP ${res.status}`;
      return {
        outcome,
        exhaustedUntil: at,
        newlyRemoved: false,
        message: `${pid}: transient HTTP ${res.status}; short wait until ${iso(at)}`,
      };
    }
    case 'too_large':
      rest(row, now + REJECTED_REST_MS, `request rejected as too large (HTTP ${res.status})`);
      return {
        outcome,
        exhaustedUntil: null,
        newlyRemoved: false,
        message: `${pid}: request too large for this model (HTTP ${res.status}); route to a model with a larger per-minute or context limit`,
      };
    case 'tier_removed': {
      const date = utcDate(now);
      row.removal_hits.push({ date, http: res.status, detail: res.body.slice(0, 200) });
      const days = new Set(row.removal_hits.map((x) => x.date));
      const was = row.status;
      row.status = days.size >= 2 ? 'removed_suspected' : 'degraded';
      // The second look must be on another day; asking again now only burns the story's attempts.
      if (row.status === 'degraded')
        rest(
          row,
          nextMidnight(now, 'UTC'),
          `HTTP ${res.status}: possibly removed, checked again tomorrow`,
        );
      return {
        outcome,
        exhaustedUntil: null,
        newlyRemoved: was !== 'removed_suspected' && row.status === 'removed_suspected',
        message: `${pid}: HTTP ${res.status} looks like the tier or model was removed (${row.status}); not retried as a rate limit`,
      };
    }
    case 'auth':
      rest(row, now + AUTH_REST_MS, 'key rejected (HTTP 401)');
      return {
        outcome,
        exhaustedUntil: null,
        newlyRemoved: false,
        message: `${pid}: key rejected (HTTP 401). Check the ${h.provider.key_env ?? 'provider'} secret.`,
      };
    case 'bad_request':
      rest(row, now + REJECTED_REST_MS, `request rejected (HTTP ${res.status})`);
      return {
        outcome,
        exhaustedUntil: null,
        newlyRemoved: false,
        message: `${pid}: request rejected (HTTP ${res.status})`,
      };
  }
}

/**
 * Limits to count usage against: the effective ones, plus an unbounded daily request counter when
 * the provider has a daily reset rule but no known size. That counter is how a first per-day 429
 * teaches us the effective limit.
 */
function trackedLimits(h: ModelHandle, row: LedgerRow): LimitSpec[] {
  const limits = effectiveLimits(h, row);
  if (!limits.some((l) => l.name === 'rpd')) {
    const rule = h.model.reset.rpd ?? h.provider.reset.rpd;
    if (rule) {
      const probe = limitsFor(h.provider, {
        ...h.model,
        limits: { rpd: Number.MAX_SAFE_INTEGER },
      })[0];
      if (probe) limits.push(probe);
    }
  }
  return limits;
}

function pickRateHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (/^(x-ratelimit-|anthropic-ratelimit-|retry-after$)/i.test(k)) out[k.toLowerCase()] = v;
  }
  return out;
}

function rateLimitUntil(
  row: LedgerRow,
  limits: LimitSpec[],
  res: HttpOutcome,
  now: number,
  rng: Rng,
): { at: number; why: string } {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(res.headers)) lower[k.toLowerCase()] = v;
  const retryAfter = parseRetryAfter(lower['retry-after'], now);
  if (retryAfter !== null) return { at: retryAfter, why: 'Retry-After header' };
  // A readout at zero tells us exactly which limit and when.
  const zero = Object.entries(row.header_readouts)
    .filter(([, r]) => r && r.remaining <= 0 && r.reset_at && Date.parse(r.reset_at) > now)
    .map(([n, r]) => ({ n, at: Date.parse(r!.reset_at!) }))
    .sort((a, b) => b.at - a.at)[0];
  if (zero) return { at: zero.at, why: `${zero.n} exhausted per provider headers` };
  const bodyDelay = parseBodyRetryDelay(res.body, now);
  if (bodyDelay !== null) return { at: bodyDelay, why: 'retryDelay in error body' };
  const mention = bodyMentionsWindow(res.body);
  if (mention === 'day' || mention === 'month') {
    const daily = limits.find((l) =>
      mention === 'day'
        ? l.name === 'rpd' || l.name === 'tpd' || l.name === 'neurons_per_day'
        : l.name === 'requests_per_month',
    );
    if (daily) {
      const at =
        daily.window.kind === 'fixed_daily_tz' || daily.window.kind === 'monthly'
          ? (fixedWindowEnd(daily.window, now) ?? now + backoff(row.consecutive_429, rng))
          : now + (isSliding(daily.window) ? daily.window.ms : 0);
      return { at, why: `${daily.name} exhausted (${mention} limit named in error body)` };
    }
  }
  return {
    at: now + backoff(row.consecutive_429, rng),
    why: `backoff after ${row.consecutive_429} consecutive 429(s)`,
  };
}

/** First 429 on a limit with no known size: the count so far is the effective limit. */
function learnFrom429(row: LedgerRow, limits: LimitSpec[], body: string, now: number): void {
  const mention = bodyMentionsWindow(body);
  if (mention !== 'day') return;
  const rpd = limits.find((l) => l.name === 'rpd');
  if (!rpd || rpd.size !== Number.MAX_SAFE_INTEGER) return;
  const st = row.windows.rpd;
  // The 429'd request was already counted; the limit is what succeeded before it.
  const used = st ? st.events.length + st.used - 1 : 0;
  if (used > 0) row.limits_seen.rpd = { size: used, source: 'learned_429', at: iso(now) };
}

/** Result of polling a provider's model list: a missing model confirms removal. */
export function recordModelListCheck(
  ledger: Ledger,
  h: ModelHandle,
  present: boolean,
  now: number,
): boolean {
  const row = ensureRow(ledger, h, now);
  if (present) return false;
  const was = row.status;
  row.removal_hits.push({
    date: utcDate(now),
    http: 0,
    detail: 'missing from provider model list',
  });
  row.status = 'removed_suspected';
  return was !== 'removed_suspected';
}

/** OpenRouter `/api/v1/key` free_model_daily_requests readout. */
export function recordDailyRequestReadout(
  ledger: Ledger,
  h: ModelHandle,
  readout: { used: number; limit: number; remaining: number },
  now: number,
): void {
  const row = ensureRow(ledger, h, now);
  const rpd = limitsFor(h.provider, h.model).find((l) => l.name === 'rpd');
  const resetAt =
    rpd && rpd.window.kind === 'fixed_daily_tz' ? fixedWindowEnd(rpd.window, now) : null;
  row.header_readouts.rpd = {
    limit: readout.limit,
    remaining: readout.remaining,
    reset_at: resetAt === null ? null : iso(resetAt),
    at: iso(now),
  };
  row.limits_seen.rpd = { size: readout.limit, source: 'header', at: iso(now) };
}

/** Parse OpenRouter's `/api/v1/key` body; null when it has no usable daily free-request numbers. */
export function parseDailyRequests(
  body: string,
): { used: number; limit: number; remaining: number } | null {
  try {
    const d = (JSON.parse(body) as { data?: { free_model_daily_requests?: unknown } }).data
      ?.free_model_daily_requests as Record<string, unknown> | undefined;
    const { used, limit, remaining } = d ?? {};
    return typeof used === 'number' && typeof limit === 'number' && typeof remaining === 'number'
      ? { used, limit, remaining }
      : null;
  } catch {
    return null;
  }
}

/** The earliest instant any of the given models could take this request; null if none ever. */
export function earliestAvailable(
  ledger: Ledger,
  handles: ModelHandle[],
  req: RequestShape,
  now: number,
): number | null {
  let best: number | null = null;
  for (const h of handles) {
    const a = admit(ledger, h, req, now);
    const at = a.ok ? now : a.kind === 'wait' ? a.until : null;
    if (at !== null && (best === null || at < best)) best = at;
  }
  return best;
}
