import { describe, expect, it } from 'vitest';
import { b64urlEncode, generateSenderKeys, generateVapidKeys } from '@simmer/core';
import { notify } from '../../actions/src/notify.ts';
import { handle } from '../src/relay.ts';
import { MemoryStore } from '../src/store.ts';

/** The publish job and the relay were only tested apart, and disagreed on the path (/send). */
describe('the publish job talks to the relay', () => {
  it('a notice reaches the push service', async () => {
    const pushed: string[] = [];
    const ua = await generateSenderKeys();
    const cfg = {
      vapid: await generateVapidKeys(),
      subject: 'mailto:ops@example.org',
      store: new MemoryStore(),
      fetchImpl: (async (u: string) => {
        pushed.push(String(u));
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch,
      now: () => Date.parse('2026-12-13T20:00:00Z'),
    };
    const relay = ((url: string, init?: RequestInit) =>
      handle(new Request(url, init), cfg)) as unknown as typeof fetch;
    const reg = await relay('https://relay.example/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
      body: JSON.stringify({
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          keys: {
            p256dh: b64urlEncode(ua.publicRaw),
            auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))),
          },
        },
      }),
    });
    const { topic } = (await reg.json()) as { topic: string };
    const r = await notify(
      { title: 'Done', body: '3 of 3 stories pass', topic: 'simmer-2026-12-13', urgency: 'high' },
      { relayUrl: 'https://relay.example/', pushTopic: topic },
      relay,
    );
    expect(r).toMatchObject({ delivered: 'push' });
    expect(pushed).toEqual(['https://fcm.googleapis.com/fcm/send/abc']);
  });
});
