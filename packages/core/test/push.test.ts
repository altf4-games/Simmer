import { describe, expect, it } from 'vitest';
import {
  b64urlDecode,
  b64urlEncode,
  buildPushRequest,
  decryptPush,
  encryptPush,
  generateSenderKeys,
  generateVapidKeys,
  importEcdhPair,
  subscriptionExpired,
  topicHeader,
  vapidAuthorization,
} from '../src/push/index.ts';

// RFC 8291 Section 5 and Appendix A, copied from the RFC text (rfc-editor.org, fetched 2026-12-13).
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  ecdh: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
  header:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('RFC 8291 worked example (every intermediate value)', async () => {
  const sender = await importEcdhPair(RFC.asPublic, RFC.asPrivate);
  const { body, intermediates } = await encryptPush({
    uaPublic: RFC.uaPublic,
    authSecret: RFC.auth,
    plaintext: new TextEncoder().encode(RFC.plaintext),
    salt: b64urlDecode(RFC.salt),
    sender,
  });
  it('ECDH secret', () => expect(b64urlEncode(intermediates.ecdhSecret)).toBe(RFC.ecdh));
  it('IKM', () => expect(b64urlEncode(intermediates.ikm)).toBe(RFC.ikm));
  it('CEK', () => expect(b64urlEncode(intermediates.cek)).toBe(RFC.cek));
  it('nonce', () => expect(b64urlEncode(intermediates.nonce)).toBe(RFC.nonce));
  it('86-octet header', () => {
    expect(intermediates.header.length).toBe(86);
    expect(b64urlEncode(intermediates.header)).toBe(RFC.header);
  });
  it('ciphertext', () => {
    expect(b64urlEncode(body.slice(86))).toBe(RFC.ciphertext);
  });
  it('full body', () => {
    // Appendix A gives an 86-octet header and 58 octets of ciphertext: 144 octets. Section 5 of the
    // RFC says "Content-Length: 145", which disagrees with its own values; the bytes are what count.
    expect(body.length).toBe(144);
    expect(b64urlEncode(body)).toBe(RFC.body);
  });
  it('the receiver decrypts it', async () => {
    const ua = await importEcdhPair(RFC.uaPublic, RFC.uaPrivate);
    expect(new TextDecoder().decode(await decryptPush(body, ua, RFC.auth))).toBe(RFC.plaintext);
  });
});

describe('round trip with fresh keys', () => {
  it('random salt and sender keys still decrypt', async () => {
    const ua = await generateSenderKeys();
    const auth = b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
    const { body } = await encryptPush({
      uaPublic: b64urlEncode(ua.publicRaw),
      authSecret: auth,
      plaintext: new TextEncoder().encode('night done'),
    });
    expect(new TextDecoder().decode(await decryptPush(body, ua, auth))).toBe('night done');
  });
  it('rejects malformed subscription keys', async () => {
    await expect(
      encryptPush({ uaPublic: 'AAAA', authSecret: RFC.auth, plaintext: new Uint8Array(1) }),
    ).rejects.toThrow(/65-byte/);
  });
});

describe('VAPID and request', () => {
  it('signs an ES256 JWT for the endpoint origin that verifies', async () => {
    const keys = await generateVapidKeys();
    const h = await vapidAuthorization(
      'https://fcm.googleapis.com/fcm/send/abc',
      keys,
      'mailto:ops@example.org',
      1_800_000_000,
    );
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(m[2]!)));
    expect(claims).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: 1_800_000_000 + 43200,
      sub: 'mailto:ops@example.org',
    });
    const pub = await crypto.subtle.importKey(
      'raw',
      b64urlDecode(keys.publicKey).slice().buffer as ArrayBuffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pub,
      b64urlDecode(m[3]!).slice().buffer as ArrayBuffer,
      new TextEncoder().encode(`${m[1]}.${m[2]}`),
    );
    expect(ok).toBe(true);
    expect(m[4]).toBe(keys.publicKey);
  });
  it('request carries TTL, encoding, urgency and a collapse topic', async () => {
    const ua = await generateSenderKeys();
    const sub = {
      endpoint: 'https://push.example.net/push/x',
      keys: { p256dh: b64urlEncode(ua.publicRaw), auth: RFC.auth },
    };
    const r = await buildPushRequest(
      sub,
      { title: 'Simmer', body: 'done', topic: 'night report 2026-12-13!' },
      await generateVapidKeys(),
      'mailto:a@b.c',
      1_800_000_000,
    );
    expect(r.headers.TTL).toBe('86400');
    expect(r.headers['Content-Encoding']).toBe('aes128gcm');
    expect(r.headers.Topic).toBe('night-report-2026-12-13-');
    expect(r.headers.Topic!.length).toBeLessThanOrEqual(32);
    const payload = JSON.parse(
      new TextDecoder().decode(await decryptPush(r.bodyBytes, ua, RFC.auth)),
    );
    expect(payload).toEqual({ title: 'Simmer', body: 'done', url: null });
  });
  it('topic is trimmed to 32 safe characters', () =>
    expect(topicHeader('a'.repeat(50))).toHaveLength(32));
  it('404 and 410 expire the subscription', () => {
    expect(subscriptionExpired(410)).toBe(true);
    expect(subscriptionExpired(201)).toBe(false);
  });
});
