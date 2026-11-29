-- Undo per-item storage for one user: rebuild the single whole-log record
-- in user_data from user_items, then mark the log as not split, so the old
-- whole-record code (sync.js/worker.js before the per-item change) takes
-- over again. Deploy the old code first, then run this with the user's id
-- in place of :uid, e.g. through `wrangler d1 execute compound --remote`.
-- user_items is left in place, and the record being replaced is backed up.

INSERT INTO user_data_backup (user_id, key, value, version, backed_up_at, note)
SELECT user_id, key, value, version, CAST(strftime('%s','now') AS INTEGER) * 1000, 'before per-item rollback'
FROM user_data WHERE user_id = :uid AND key = 'foodlog:v5';

UPDATE user_data SET
  value = (
    SELECT json_patch(
      json_object(
        'days', (SELECT json_group_object(substr(path, 6), json(value)) FROM user_items
                 WHERE user_id = :uid AND key = 'foodlog:v5' AND path LIKE 'days/%' AND value IS NOT NULL),
        'workouts', (SELECT json_group_object(substr(path, 10), json(value)) FROM user_items
                 WHERE user_id = :uid AND key = 'foodlog:v5' AND path LIKE 'workouts/%' AND value IS NOT NULL)
      ),
      (SELECT json_group_object(path, json(value)) FROM user_items
       WHERE user_id = :uid AND key = 'foodlog:v5' AND instr(path, '/') = 0 AND value IS NOT NULL)
    )
  ),
  -- Jump past the version the old code saw from the per-item server, so
  -- every device takes this copy.
  version = 2000000 + (SELECT rev FROM user_items_state WHERE user_id = :uid AND key = 'foodlog:v5'),
  updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE user_id = :uid AND key = 'foodlog:v5';

DELETE FROM user_items_state WHERE user_id = :uid AND key = 'foodlog:v5';
