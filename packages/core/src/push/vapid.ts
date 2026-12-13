import { b64urlDecode, b64urlEncode, utf8 } from './base64url.ts';

/** VAPID (RFC 8292): an ES256 JWT identifying the sender to the push service. */

export interface VapidKeys {
  publicKey: string; // base64url uncompressed point (the applicationServerKey given to browsers)
  privateKey: string; // base64url scalar d
}

export async function generateVapidKeys(): Promise<VapidKeys> {
  const kp = (await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', kp.privateKey);
  const raw = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey));
  return { publicKey: b64urlEncode(raw), privateKey: jwk.d! };
}

async function signingKey(keys: VapidKeys): Promise<CryptoKey> {
  const pub = b64urlDecode(keys.publicKey);
  return globalThis.crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: b64urlEncode(pub.slice(1, 33)),
      y: b64urlEncode(pub.slice(33, 65)),
      d: keys.privateKey,
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

export async function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  subject: string,
  nowSeconds: number,
): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  // 12 hours: under the 24-hour maximum push services accept.
  const claims = b64urlEncode(
    utf8(JSON.stringify({ aud, exp: nowSeconds + 12 * 3600, sub: subject })),
  );
  const input = `${header}.${claims}`;
  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      await signingKey(keys),
      utf8(input).slice().buffer as ArrayBuffer,
    ),
  );
  return `vapid t=${input}.${b64urlEncode(sig)}, k=${keys.publicKey}`;
}
