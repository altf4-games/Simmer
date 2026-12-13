import { b64urlDecode, b64urlEncode, concat, utf8 } from './base64url.ts';

/**
 * Web Push message encryption: RFC 8291 key derivation over the RFC 8188 aes128gcm content coding.
 * Web Crypto only, so the same code runs in Node 22 and in a Cloudflare Worker.
 *
 * CLAUDE.md §9: a single wrong HKDF byte makes browsers silently drop the message while the push
 * service still returns 201. The test suite checks every intermediate value against RFC 8291
 * Appendix A.
 */

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

/** Web Crypto wants an ArrayBuffer-backed view; copy to be safe across runtimes. */
function buf(u: Uint8Array): ArrayBuffer {
  return u.slice().buffer as ArrayBuffer;
}

async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: buf(salt), info: buf(info) },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

export interface SenderKeys {
  publicRaw: Uint8Array; // 65-byte uncompressed point
  privateKey: CryptoKey; // ECDH
}

export async function generateSenderKeys(): Promise<SenderKeys> {
  const kp = (await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle().exportKey('raw', kp.publicKey));
  return { publicRaw: raw, privateKey: kp.privateKey };
}

/** Import a P-256 key pair from raw public point and base64url private scalar `d`. */
export async function importEcdhPair(publicB64: string, privateB64: string): Promise<SenderKeys> {
  const pub = b64urlDecode(publicB64);
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: b64urlEncode(pub.slice(1, 33)),
    y: b64urlEncode(pub.slice(33, 65)),
    d: privateB64.replace(/\s+/g, ''),
    ext: true,
  };
  const privateKey = await subtle().importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  return { publicRaw: pub, privateKey };
}

export interface Intermediates {
  ecdhSecret: Uint8Array;
  ikm: Uint8Array;
  cek: Uint8Array;
  nonce: Uint8Array;
  header: Uint8Array;
}

export interface EncryptOptions {
  /** Subscription keys from the browser (PushSubscription.toJSON().keys). */
  uaPublic: string; // base64url, p256dh
  authSecret: string; // base64url, auth
  plaintext: Uint8Array;
  /** Injected for tests; random in production. */
  salt?: Uint8Array;
  sender?: SenderKeys;
  recordSize?: number;
}

export async function encryptPush(
  opts: EncryptOptions,
): Promise<{ body: Uint8Array; intermediates: Intermediates }> {
  const uaPublic = b64urlDecode(opts.uaPublic);
  const auth = b64urlDecode(opts.authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4)
    throw new Error('p256dh must be a 65-byte uncompressed P-256 point');
  if (auth.length !== 16) throw new Error('auth secret must be 16 bytes');
  const salt = opts.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const sender = opts.sender ?? (await generateSenderKeys());
  const rs = opts.recordSize ?? 4096;

  const uaKey = await subtle().importKey(
    'raw',
    buf(uaPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await subtle().deriveBits({ name: 'ECDH', public: uaKey }, sender.privateKey, 256),
  );

  const keyInfo = concat(utf8('WebPush: info'), new Uint8Array([0]), uaPublic, sender.publicRaw);
  const ikm = await hkdf(auth, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(
    salt,
    ikm,
    concat(utf8('Content-Encoding: aes128gcm'), new Uint8Array([0])),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    concat(utf8('Content-Encoding: nonce'), new Uint8Array([0])),
    12,
  );

  // Single record: plaintext || 0x02 (last-record delimiter). Must fit rs - 16 (tag).
  if (opts.plaintext.length + 1 + 16 > rs)
    throw new Error(`payload too large for one ${rs}-byte record`);
  const padded = concat(opts.plaintext, new Uint8Array([2]));
  const aes = await subtle().importKey('raw', buf(cek), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv: buf(nonce), tagLength: 128 }, aes, buf(padded)),
  );

  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, rs);
  const header = concat(salt, rsBytes, new Uint8Array([sender.publicRaw.length]), sender.publicRaw);
  return { body: concat(header, ct), intermediates: { ecdhSecret, ikm, cek, nonce, header } };
}

/** Receiver side, for tests and the single-user mode self-check. */
export async function decryptPush(
  body: Uint8Array,
  ua: SenderKeys,
  authSecret: string,
): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const idlen = body[20]!;
  const asPublic = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  const asKey = await subtle().importKey(
    'raw',
    buf(asPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const ecdh = new Uint8Array(
    await subtle().deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256),
  );
  const keyInfo = concat(utf8('WebPush: info'), new Uint8Array([0]), ua.publicRaw, asPublic);
  const ikm = await hkdf(b64urlDecode(authSecret), ecdh, keyInfo, 32);
  const cek = await hkdf(
    salt,
    ikm,
    concat(utf8('Content-Encoding: aes128gcm'), new Uint8Array([0])),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    concat(utf8('Content-Encoding: nonce'), new Uint8Array([0])),
    12,
  );
  const aes = await subtle().importKey('raw', buf(cek), 'AES-GCM', false, ['decrypt']);
  const padded = new Uint8Array(
    await subtle().decrypt({ name: 'AES-GCM', iv: buf(nonce), tagLength: 128 }, aes, buf(ct)),
  );
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error('bad padding delimiter');
  return padded.slice(0, end);
}
