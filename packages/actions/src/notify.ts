import { BRAND } from '@simmer/core';
import { loadConfig } from './files.ts';

/**
 * Notification path with fallbacks (CLAUDE.md §9): web push via the relay, then ntfy, then a
 * Discord webhook. The PR itself is the last resort and always exists.
 */
export interface Notice {
  title: string;
  body: string;
  url?: string;
  /** Collapse key: repeated notices with the same topic replace each other. */
  topic?: string;
  urgency?: 'low' | 'normal' | 'high';
}

export interface Channels {
  relayUrl?: string | null;
  pushTopic?: string | null;
  ntfyTopic?: string | null;
  ntfyServer?: string;
  discordWebhook?: string | null;
}

/** The channels set up for this repo: the relay from its config, the rest from the environment. */
export function channelsFrom(configDir: string, env: Record<string, string | undefined>): Channels {
  return {
    relayUrl: loadConfig(configDir).notify.relay_url,
    pushTopic: env[`${BRAND.envPrefix}PUSH_TOPIC`] || null,
    ntfyTopic: env[`${BRAND.envPrefix}NTFY_TOPIC`] || null,
    ntfyServer: env[`${BRAND.envPrefix}NTFY_SERVER`] || undefined,
    discordWebhook: env[`${BRAND.envPrefix}DISCORD_WEBHOOK`] || null,
  };
}

export interface NotifyResult {
  delivered: 'push' | 'ntfy' | 'discord' | null;
  attempts: { channel: string; ok: boolean; detail: string }[];
}

export async function notify(
  n: Notice,
  ch: Channels,
  fetchImpl: typeof fetch = fetch,
): Promise<NotifyResult> {
  const attempts: NotifyResult['attempts'] = [];
  const timeout = () => AbortSignal.timeout(15_000);

  if (ch.relayUrl && ch.pushTopic) {
    try {
      const r = await fetchImpl(`${ch.relayUrl.replace(/\/+$/, '')}/api/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ch.pushTopic}` },
        body: JSON.stringify({
          title: n.title,
          body: n.body,
          url: n.url ?? null,
          collapse: n.topic ?? null,
          urgency: n.urgency ?? 'normal',
        }),
        signal: timeout(),
      });
      attempts.push({ channel: 'push', ok: r.ok, detail: `HTTP ${r.status}` });
      if (r.ok) return { delivered: 'push', attempts };
    } catch (e) {
      attempts.push({ channel: 'push', ok: false, detail: (e as Error).message });
    }
  }
  if (ch.ntfyTopic) {
    try {
      const server = (ch.ntfyServer ?? 'https://ntfy.sh').replace(/\/+$/, '');
      const headers: Record<string, string> = {
        Title: n.title.slice(0, 250),
        Priority: n.urgency === 'high' ? '4' : '3',
        Tags: BRAND.bin,
      };
      if (n.url) headers.Click = n.url;
      // ntfy messages are limited to 4,096 bytes.
      const r = await fetchImpl(`${server}/${encodeURIComponent(ch.ntfyTopic)}`, {
        method: 'POST',
        headers,
        body: n.body.slice(0, 3800),
        signal: timeout(),
      });
      attempts.push({ channel: 'ntfy', ok: r.ok, detail: `HTTP ${r.status}` });
      if (r.ok) return { delivered: 'ntfy', attempts };
    } catch (e) {
      attempts.push({ channel: 'ntfy', ok: false, detail: (e as Error).message });
    }
  }
  if (ch.discordWebhook) {
    try {
      const content = `**${n.title}**\n${n.body}${n.url ? `\n${n.url}` : ''}`.slice(0, 1900);
      const r = await fetchImpl(ch.discordWebhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Story titles come from a model: never let one ping a whole server.
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        signal: timeout(),
      });
      attempts.push({ channel: 'discord', ok: r.ok, detail: `HTTP ${r.status}` });
      if (r.ok) return { delivered: 'discord', attempts };
    } catch (e) {
      attempts.push({ channel: 'discord', ok: false, detail: (e as Error).message });
    }
  }
  return { delivered: null, attempts };
}
