-- Topics are bearer secrets; only their SHA-256 hash is stored, so a database leak cannot send.
CREATE TABLE IF NOT EXISTS subscriptions (
  topic_hash TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_sent_at INTEGER
);

-- Fixed-window counters for rate limits (per topic for /send, per hashed IP for /register).
CREATE TABLE IF NOT EXISTS rate (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);
