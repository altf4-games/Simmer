import { encryptPush } from './ece.ts';
import { utf8 } from './base64url.ts';
import { vapidAuthorization, type VapidKeys } from './vapid.ts';
import type { HttpRequestSpec } from '../providers/types.ts';

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  /** Collapse key: a newer message with the same topic replaces an undelivered older one. */
  topic?: string;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  ttlSeconds?: number;
}

/** Topic header: up to 32 characters from the URL-safe base64 alphabet (RFC 8030 §5.4). */
export function topicHeader(t: string): string {
  return t.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
}

/** Build (but do not send) the push request. Payload is a small JSON the service worker renders. */
export async function buildPushRequest(
  sub: PushSubscriptionJson,
  msg: PushMessage,
  vapid: VapidKeys,
  subject: string,
  nowSeconds: number,
): Promise<HttpRequestSpec & { bodyBytes: Uint8Array }> {
  const payload = utf8(JSON.stringify({ title: msg.title, body: msg.body, url: msg.url ?? null }));
  const { body } = await encryptPush({
    uaPublic: sub.keys.p256dh,
    authSecret: sub.keys.auth,
    plaintext: payload,
  });
  const headers: Record<string, string> = {
    // TTL is required (RFC 8030); push services answer 400 without it.
    TTL: String(msg.ttlSeconds ?? 24 * 3600),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    Urgency: msg.urgency ?? 'normal',
    Authorization: await vapidAuthorization(sub.endpoint, vapid, subject, nowSeconds),
  };
  if (msg.topic) headers.Topic = topicHeader(msg.topic);
  return { url: sub.endpoint, method: 'POST', headers, body: '', bodyBytes: body };
}

/** 404 and 410 mean the subscription is gone: delete it. */
export function subscriptionExpired(status: number): boolean {
  return status === 404 || status === 410;
}
