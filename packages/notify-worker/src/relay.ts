import {
  b64urlDecode,
  b64urlEncode,
  buildPushRequest,
  type PushSubscriptionJson,
  subscriptionExpired,
  type VapidKeys,
} from '@simmer/core';
import type { Store } from './store.ts';

/**
 * The relay's request handling, independent of the Workers runtime so it can be tested in Node.
 *
 *   GET  /api/vapid-public-key    the applicationServerKey for PushManager.subscribe
 *   POST /api/register            {subscription} -> {topic}; topic is a 128-bit bearer secret
 *   POST /api/send                Authorization: Bearer <topic>; {title, body, url?, collapse?, urgency?}
 *   POST /api/unregister          Authorization: Bearer <topic>; deletes the subscription
 *
 * Endpoints are capability URLs: never logged, never returned. Topics are stored hashed.
 */
export interface RelayConfig {
  vapid: VapidKeys;
  subject: string;
  store: Store;
  fetchImpl?: typeof fetch;
  now?: () => number;
  limits?: Partial<Limits>;
}

export interface Limits {
  sendPerHour: number;
  sendPerDay: number;
  registerPerHourPerIp: number;
  maxTitle: number;
  maxBody: number;
}

export const DEFAULT_LIMITS: Limits = {
  sendPerHour: 20,
  sendPerDay: 60,
  registerPerHourPerIp: 10,
  maxTitle: 120,
  maxBody: 1000,
};

/**
 * Push services the relay will POST to. Anything else is refused so the relay cannot be used to
 * send requests to arbitrary hosts. UNVERIFIED as a complete list: extend when a browser uses
 * another host (the error message names the host).
 */
export const PUSH_HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  });

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** One counter per network: an IPv6 user owns a whole /64, so the last half says nothing. */
export function network(ip: string): string {
  if (!ip.includes(':') || /^::ffff:[\d.]+$/i.test(ip)) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const full =
    tail === undefined
      ? a
      : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return `${full
    .slice(0, 4)
    .map((h) => h.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

/** Is this a real point on P-256? A wrong one is only noticed when the first push fails. */
async function validPoint(p256dh: string): Promise<boolean> {
  try {
    await crypto.subtle.importKey(
      'raw',
      new Uint8Array(b64urlDecode(p256dh)),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    return true;
  } catch {
    return false;
  }
}

export function newTopic(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

export function validSubscription(
  x: unknown,
): { ok: true; sub: PushSubscriptionJson } | { ok: false; reason: string } {
  const s = x as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== 'string' || !s.keys)
    return { ok: false, reason: 'subscription must have endpoint and keys' };
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return { ok: false, reason: 'endpoint is not a URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'endpoint must be https' };
  if (!PUSH_HOSTS.some((re) => re.test(url.hostname)))
    return { ok: false, reason: `push service ${url.hostname} is not on the relay's list` };
  const { p256dh, auth } = s.keys;
  if (typeof p256dh !== 'string' || typeof auth !== 'string')
    return { ok: false, reason: 'keys.p256dh and keys.auth are required' };
  try {
    if (b64urlDecode(p256dh).length !== 65)
      return { ok: false, reason: 'keys.p256dh must be a 65-byte P-256 point' };
    if (b64urlDecode(auth).length !== 16)
      return { ok: false, reason: 'keys.auth must be 16 bytes' };
  } catch {
    return { ok: false, reason: 'keys must be base64url' };
  }
  return { ok: true, sub: { endpoint: s.endpoint, keys: { p256dh, auth } } };
}

function bearer(req: Request): string | null {
  const m = /^Bearer\s+([A-Za-z0-9_-]{16,64})$/.exec(req.headers.get('authorization') ?? '');
  return m?.[1] ?? null;
}

async function readJson(req: Request, max = 8192): Promise<unknown> {
  const text = await req.text();
  if (text.length > max) throw new Error('body too large');
  return JSON.parse(text);
}

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.slice(0, n) : '');

export async function handle(req: Request, cfg: RelayConfig): Promise<Response> {
  const url = new URL(req.url);
  const now = (cfg.now ?? Date.now)();
  const L = { ...DEFAULT_LIMITS, ...cfg.limits };
  const hour = Math.floor(now / 3600_000) * 3600_000;
  const day = Math.floor(now / 86400_000) * 86400_000;

  if (req.method === 'GET' && url.pathname === '/api/vapid-public-key') {
    return json(200, { publicKey: cfg.vapid.publicKey });
  }
  if (req.method !== 'POST') return json(405, { error: 'method not allowed' });

  if (url.pathname === '/api/register') {
    const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
    if (
      (await cfg.store.hit(`reg:${await sha256Hex(network(ip))}`, hour)) > L.registerPerHourPerIp
    ) {
      return json(
        429,
        { error: 'too many sign-ups from this address; try again in an hour' },
        { 'retry-after': String(Math.ceil((hour + 3600_000 - now) / 1000)) },
      );
    }
    let body: { subscription?: unknown };
    try {
      body = (await readJson(req)) as { subscription?: unknown };
    } catch {
      return json(400, { error: 'body must be JSON' });
    }
    const v = validSubscription(body.subscription);
    if (!v.ok) return json(400, { error: v.reason });
    if (!(await validPoint(v.sub.keys.p256dh)))
      return json(400, { error: 'keys.p256dh is not a valid P-256 key' });
    const topic = newTopic();
    await cfg.store.put(await sha256Hex(topic), v.sub, now);
    // Opportunistic cleanup keeps the counter table small without a cron.
    await cfg.store.pruneRate(day - 86400_000);
    return json(201, { topic });
  }

  const topic = bearer(req);
  if (!topic) return json(401, { error: 'Authorization: Bearer <topic> required' });
  const th = await sha256Hex(topic);

  if (url.pathname === '/api/unregister') {
    const gone = await cfg.store.delete(th);
    return json(gone ? 200 : 404, { deleted: gone });
  }

  if (url.pathname === '/api/send') {
    const sub = await cfg.store.get(th);
    if (!sub) return json(404, { error: 'unknown topic (it may have expired: opt in again)' });
    if (
      (await cfg.store.hit(`send:h:${th}`, hour)) > L.sendPerHour ||
      (await cfg.store.hit(`send:d:${th}`, day)) > L.sendPerDay
    ) {
      return json(
        429,
        { error: 'rate limit for this topic' },
        { 'retry-after': String(Math.ceil((hour + 3600_000 - now) / 1000)) },
      );
    }
    let body: Record<string, unknown>;
    try {
      body = (await readJson(req)) as Record<string, unknown>;
    } catch {
      return json(400, { error: 'body must be JSON' });
    }
    const title = clip(body.title, L.maxTitle);
    if (!title) return json(400, { error: 'title is required' });
    const urgency = ['very-low', 'low', 'normal', 'high'].includes(body.urgency as string)
      ? (body.urgency as 'low')
      : 'normal';
    const link =
      typeof body.url === 'string' && /^https:\/\//.test(body.url)
        ? body.url.slice(0, 500)
        : undefined;
    const r = await buildPushRequest(
      sub,
      {
        title,
        body: clip(body.body, L.maxBody),
        url: link,
        topic: clip(body.collapse, 64) || undefined,
        urgency,
        ttlSeconds: 24 * 3600,
      },
      cfg.vapid,
      cfg.subject,
      Math.floor(now / 1000),
    );
    const res = await (cfg.fetchImpl ?? fetch)(r.url, {
      method: 'POST',
      headers: r.headers,
      // Copy into an ArrayBuffer-backed view: fetch types reject SharedArrayBuffer-backed bytes.
      body: new Uint8Array(r.bodyBytes),
    });
    if (subscriptionExpired(res.status)) {
      await cfg.store.delete(th);
      return json(410, { error: 'the browser subscription has expired; opt in again' });
    }
    if (!res.ok) return json(502, { error: `push service answered ${res.status}` });
    await cfg.store.markSent(th, now);
    return json(202, { sent: true });
  }
  return json(404, { error: 'not found' });
}
