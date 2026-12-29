import { beforeAll, describe, expect, it } from 'vitest';
import {
  b64urlEncode,
  decryptPush,
  generateSenderKeys,
  generateVapidKeys,
  type SenderKeys,
  type VapidKeys,
} from '@simmer/core';
import { handle, network, sha256Hex, validSubscription } from '../src/relay.ts';
import { MemoryStore } from '../src/store.ts';

const ORIGIN = 'https://notify.example';
let vapid: VapidKeys;
let ua: SenderKeys;
let auth: string;

beforeAll(async () => {
  vapid = await generateVapidKeys();
  ua = await generateSenderKeys();
  auth = b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
});

const sub = () => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
  keys: { p256dh: b64urlEncode(ua.publicRaw), auth },
});

function pushService(status = 201) {
  const calls: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: init?.body as Uint8Array,
    });
    return new Response(null, { status });
  }) as typeof fetch;
  return { f, calls };
}

function relay(
  store = new MemoryStore(),
  ps = pushService(),
  now = () => Date.parse('2026-12-13T20:00:00Z'),
) {
  const cfg = { vapid, subject: 'mailto:ops@example.org', store, fetchImpl: ps.f, now };
  const call = (path: string, init: RequestInit & { topic?: string } = {}) =>
    handle(
      new Request(`${ORIGIN}${path}`, {
        method: init.method ?? 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.9',
          ...(init.topic ? { authorization: `Bearer ${init.topic}` } : {}),
          ...(init.headers as Record<string, string>),
        },
        body: init.body,
      }),
      cfg,
    );
  return { call, store, ps };
}

async function register(r: ReturnType<typeof relay>): Promise<string> {
  const res = await r.call('/api/register', { body: JSON.stringify({ subscription: sub() }) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { topic: string }).topic;
}

describe('relay', () => {
  it('serves the VAPID public key', async () => {
    const res = await relay().call('/api/vapid-public-key', { method: 'GET' });
    expect(await res.json()).toEqual({ publicKey: vapid.publicKey });
  });

  it('registers, stores only the topic hash, and sends an encrypted push the browser can read', async () => {
    const r = relay();
    const topic = await register(r);
    expect(topic).toMatch(/^[A-Za-z0-9_-]{22}$/); // 128 bits
    expect(r.store.subs.has(topic)).toBe(false);
    expect(r.store.subs.has(await sha256Hex(topic))).toBe(true);

    const res = await r.call('/api/send', {
      topic,
      body: JSON.stringify({
        title: 'Simmer: all done',
        body: '12 of 14 stories pass',
        url: 'https://github.com/o/r/pull/1',
        collapse: 'simmer-2026-12-13',
        urgency: 'high',
      }),
    });
    expect(res.status).toBe(202);
    const sent = r.ps.calls[0]!;
    expect(sent.url).toBe(sub().endpoint);
    expect(sent.headers.TTL).toBe('86400');
    expect(sent.headers.Urgency).toBe('high');
    expect(sent.headers['Content-Encoding']).toBe('aes128gcm');
    expect(sent.headers.Authorization).toMatch(/^vapid t=.+, k=/);
    expect(sent.headers.Topic!.length).toBeLessThanOrEqual(32);
    const plain = JSON.parse(new TextDecoder().decode(await decryptPush(sent.body, ua, auth)));
    expect(plain).toEqual({
      title: 'Simmer: all done',
      body: '12 of 14 stories pass',
      url: 'https://github.com/o/r/pull/1',
    });
  });

  it('refuses endpoints that are not known push services (no open proxy)', async () => {
    for (const endpoint of [
      'https://attacker.example/x',
      'http://fcm.googleapis.com/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://169.254.169.254/latest',
    ]) {
      expect(validSubscription({ ...sub(), endpoint }).ok).toBe(false);
    }
    expect(validSubscription({ ...sub(), keys: { p256dh: 'AAAA', auth } }).ok).toBe(false);
    const res = await relay().call('/api/register', {
      body: JSON.stringify({ subscription: { ...sub(), endpoint: 'https://attacker.example/x' } }),
    });
    expect(res.status).toBe(400);
  });

  it('needs the topic as a bearer token', async () => {
    const r = relay();
    await register(r);
    expect((await r.call('/api/send', { body: '{"title":"x"}' })).status).toBe(401);
    expect(
      (await r.call('/api/send', { topic: 'AAAAAAAAAAAAAAAAAAAAAA', body: '{"title":"x"}' }))
        .status,
    ).toBe(404);
  });

  it('holds the per-topic rate limit under a flood', async () => {
    const r = relay();
    const topic = await register(r);
    const codes: number[] = [];
    for (let i = 0; i < 30; i++)
      codes.push(
        (await r.call('/api/send', { topic, body: JSON.stringify({ title: `n${i}` }) })).status,
      );
    expect(codes.filter((c) => c === 202)).toHaveLength(20);
    expect(codes.slice(20).every((c) => c === 429)).toBe(true);
    expect(r.ps.calls).toHaveLength(20);
  });

  it('rate-limits sign-ups per address', async () => {
    const r = relay();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++)
      codes.push(
        (await r.call('/api/register', { body: JSON.stringify({ subscription: sub() }) })).status,
      );
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    expect(codes.at(-1)).toBe(429);
  });

  it('deletes the subscription when the push service says it is gone', async () => {
    const r = relay(new MemoryStore(), pushService(410));
    const topic = await register(r);
    expect((await r.call('/api/send', { topic, body: '{"title":"x"}' })).status).toBe(410);
    expect(r.store.subs.size).toBe(0);
  });

  it('lets the user delete their subscription', async () => {
    const r = relay();
    const topic = await register(r);
    expect((await r.call('/api/unregister', { topic })).status).toBe(200);
    expect((await r.call('/api/send', { topic, body: '{"title":"x"}' })).status).toBe(404);
  });

  it('drops non-https links and clips long text', async () => {
    const r = relay();
    const topic = await register(r);
    await r.call('/api/send', {
      topic,
      body: JSON.stringify({
        title: 'x'.repeat(500),
        body: 'y'.repeat(5000),
        url: 'javascript:alert(1)',
      }),
    });
    const plain = JSON.parse(
      new TextDecoder().decode(await decryptPush(r.ps.calls[0]!.body, ua, auth)),
    ) as { title: string; body: string; url: string | null };
    expect(plain.title).toHaveLength(120);
    expect(plain.body).toHaveLength(1000);
    expect(plain.url).toBeNull();
  });

  it('never returns the endpoint in any response', async () => {
    const r = relay();
    const topic = await register(r);
    const bodies = await Promise.all([
      r.call('/api/send', { topic, body: '{"title":"x"}' }).then((x) => x.text()),
      r.call('/api/unregister', { topic }).then((x) => x.text()),
    ]);
    for (const b of bodies) expect(b).not.toContain('fcm.googleapis.com');
  });
});

describe('sign-up abuse', () => {
  it('counts a whole IPv6 /64 as one caller', () => {
    expect(network('2001:db8:1:1::1')).toBe(network('2001:0db8:1:1:ffff:2:3:4'));
    expect(network('2001:db8:1:1::1')).not.toBe(network('2001:db8:1:2::1'));
    expect(network('::1')).toBe('0:0:0:0::/64');
    expect(network('203.0.113.9')).toBe('203.0.113.9');
  });

  it('refuses a key that is not on the curve', async () => {
    const { call } = relay();
    const bad = b64urlEncode(new Uint8Array(65).fill(4));
    const s = sub();
    const res = await call('/api/register', {
      body: JSON.stringify({ subscription: { ...s, keys: { ...s.keys, p256dh: bad } } }),
    });
    expect(res.status).toBe(400);
  });
});
