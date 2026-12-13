import type { PushSubscriptionJson } from '@simmer/core';

/** Storage the relay needs. D1 in production, a Map in tests. */
export interface Store {
  put(topicHash: string, sub: PushSubscriptionJson, now: number): Promise<void>;
  get(topicHash: string): Promise<PushSubscriptionJson | null>;
  delete(topicHash: string): Promise<boolean>;
  markSent(topicHash: string, now: number): Promise<void>;
  /** Increment a fixed-window counter and return the new count. */
  hit(key: string, windowStart: number): Promise<number>;
  /** Delete counters from windows that ended before `before`. */
  pruneRate(before: number): Promise<void>;
}

/** The subset of the D1 API this file uses (avoids a dependency on @cloudflare/workers-types). */
export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<{ meta?: { changes?: number } }>;
      first<T>(): Promise<T | null>;
    };
  };
}

export class D1Store implements Store {
  private readonly db: D1Like;
  constructor(db: D1Like) {
    this.db = db;
  }

  async put(topicHash: string, sub: PushSubscriptionJson, now: number): Promise<void> {
    await this.db
      .prepare(
        'INSERT OR REPLACE INTO subscriptions (topic_hash, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(topicHash, sub.endpoint, sub.keys.p256dh, sub.keys.auth, now)
      .run();
  }

  async get(topicHash: string): Promise<PushSubscriptionJson | null> {
    const row = await this.db
      .prepare('SELECT endpoint, p256dh, auth FROM subscriptions WHERE topic_hash = ?')
      .bind(topicHash)
      .first<{ endpoint: string; p256dh: string; auth: string }>();
    return row ? { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } } : null;
  }

  async delete(topicHash: string): Promise<boolean> {
    const r = await this.db
      .prepare('DELETE FROM subscriptions WHERE topic_hash = ?')
      .bind(topicHash)
      .run();
    return (r.meta?.changes ?? 0) > 0;
  }

  async markSent(topicHash: string, now: number): Promise<void> {
    await this.db
      .prepare('UPDATE subscriptions SET last_sent_at = ? WHERE topic_hash = ?')
      .bind(now, topicHash)
      .run();
  }

  async hit(key: string, windowStart: number): Promise<number> {
    const row = await this.db
      .prepare(
        'INSERT INTO rate (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 RETURNING count',
      )
      .bind(key, windowStart)
      .first<{ count: number }>();
    return row?.count ?? 1;
  }

  async pruneRate(before: number): Promise<void> {
    await this.db.prepare('DELETE FROM rate WHERE window_start < ?').bind(before).run();
  }
}

export class MemoryStore implements Store {
  readonly subs = new Map<string, PushSubscriptionJson & { sent?: number }>();
  readonly rate = new Map<string, number>();

  async put(topicHash: string, sub: PushSubscriptionJson): Promise<void> {
    this.subs.set(topicHash, sub);
  }
  async get(topicHash: string): Promise<PushSubscriptionJson | null> {
    const s = this.subs.get(topicHash);
    return s ? { endpoint: s.endpoint, keys: s.keys } : null;
  }
  async delete(topicHash: string): Promise<boolean> {
    return this.subs.delete(topicHash);
  }
  async markSent(topicHash: string, now: number): Promise<void> {
    const s = this.subs.get(topicHash);
    if (s) s.sent = now;
  }
  async hit(key: string, windowStart: number): Promise<number> {
    const k = `${key}@${windowStart}`;
    const n = (this.rate.get(k) ?? 0) + 1;
    this.rate.set(k, n);
    return n;
  }
  async pruneRate(before: number): Promise<void> {
    for (const k of this.rate.keys()) if (Number(k.split('@')[1]) < before) this.rate.delete(k);
  }
}
