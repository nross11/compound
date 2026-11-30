-- iPhone steps sync (Shortcut). The worker also creates these on first use.
-- One revocable key per user; only its SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS sync_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS sync_tokens_user ON sync_tokens(user_id);

-- Daily step counts sent by the Shortcut. The app copies them into the log.
CREATE TABLE IF NOT EXISTS synced_steps (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  steps INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, date)
);
