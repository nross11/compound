-- Per-entry storage: each user's log is split into small items, one per day
-- ("days/2026-11-28"), one per workout ("workouts/<id>"), and one per other
-- top-level field ("settings", "exercises", ...). Each item has its own
-- version, so saving one meal sends one day, and two devices only clash when
-- they edit the same item.
CREATE TABLE IF NOT EXISTS user_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  path TEXT NOT NULL,
  value TEXT,              -- JSON; NULL once deleted
  version INTEGER NOT NULL,
  rev INTEGER NOT NULL,    -- the user's change counter when this item last changed
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key, path)
);
CREATE INDEX IF NOT EXISTS user_items_rev ON user_items(user_id, key, rev);

-- One row per user and key: the change counter, plus which version of the
-- old whole-record row (user_data) was split into items.
CREATE TABLE IF NOT EXISTS user_items_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  rev INTEGER NOT NULL,
  migrated_from_version INTEGER,
  migrated_at INTEGER,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS user_data_backup (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL,
  backed_up_at INTEGER NOT NULL,
  note TEXT
);
