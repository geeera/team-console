-- #1584: the expiry passes miss no file, catch up, and cost no more for one task with thousands of files (ADR 0016
-- "Expiry misses nothing", docs/security/1555-file-attachments.md F20).
--
-- A pass walks holders in order from its cursor, so a holder that appears behind the cursor would never be judged.
-- Two can: a link that takes the id of a removed one (`attachment_links.id` has no AUTOINCREMENT, which would cost a
-- written row per link), and a task closed with an earlier time than the pass has reached (an import). Triggers move
-- the cursor back to just before them, and neither writes anything on the ordinary path.

-- Rebuilt for the comments' own passes (a CHECK cannot be altered) and three columns:
--   within  where the pass stopped inside the task `ref` (empty: that task is done), so a task with thousands of files
--           is walked once, never from its start again;
--   behind  the pass has more to do: it goes on at the next hourly tick instead of the next day;
--   moved   counts what the triggers saw. A pass stores its cursor only if this is as it read it, so a holder that
--           appeared while it ran, behind its start or before its end, is not passed over.
CREATE TABLE attachment_sweeps_next (
  name   TEXT PRIMARY KEY NOT NULL CHECK (name IN (
    'abandoned', 'expired-items-video', 'expired-items-other', 'expired-comments-video', 'expired-comments-other',
    'expired-links-video', 'expired-links-other'
  )),
  at     TEXT NOT NULL,
  ref    TEXT NOT NULL,
  within TEXT NOT NULL DEFAULT '',
  behind INTEGER NOT NULL DEFAULT 0 CHECK (behind IN (0, 1)),
  moved  INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT INTO attachment_sweeps_next (name, at, ref) SELECT name, at, ref FROM attachment_sweeps;
-- Until now one pass walked a task's own files and its comments': both go on from where it stopped.
INSERT INTO attachment_sweeps_next (name, at, ref)
  SELECT replace(name, 'expired-items-', 'expired-comments-'), at, ref FROM attachment_sweeps
  WHERE name IN ('expired-items-video', 'expired-items-other');
DROP TABLE attachment_sweeps;
ALTER TABLE attachment_sweeps_next RENAME TO attachment_sweeps;
-- Every pass has its row from the start, so the triggers reach one that has not run yet.
INSERT INTO attachment_sweeps (name, at, ref)
  SELECT n.value, '', '0' FROM json_each('["expired-items-video", "expired-items-other", "expired-comments-video",
    "expired-comments-other", "expired-links-video", "expired-links-other"]') n
  WHERE n.value NOT IN (SELECT name FROM attachment_sweeps);

-- For the hourly question "is any behind?", which then reads no row on a quiet day. Not partial: SQLite would scan a
-- partial index, and even an empty scan counts as a row read. Its entry changes only when `behind` does.
CREATE INDEX attachment_sweeps_behind ON attachment_sweeps (behind);

-- SQLite gives the next link the highest id plus one, so removing the highest frees its id, and no cursor may stand
-- above the highest id left.
CREATE TRIGGER attachment_links_removal_moves_expiry_back
AFTER DELETE ON attachment_links
WHEN OLD.id > (SELECT COALESCE(MAX(id), 0) FROM attachment_links)
BEGIN
  UPDATE attachment_sweeps SET
    ref = CAST(MIN(CAST(ref AS INTEGER), (SELECT COALESCE(MAX(id), 0) FROM attachment_links)) AS TEXT),
    behind = 1, moved = moved + 1
  WHERE name IN ('expired-links-video', 'expired-links-other');
END;

-- Only an update can close a task that already holds files: one inserted closed gets its links later, and a link's own
-- days, counted from its sending, bring the pass to that file. A closing older than 29 days (the shortest retention is
-- 30) may land among the tasks a running pass is judging, so it counts as `moved` wherever the cursor stands.
CREATE TRIGGER items_closing_moves_expiry_back
AFTER UPDATE OF closed_at ON items
WHEN NEW.closed_at IS NOT NULL AND NEW.closed_at IS NOT OLD.closed_at
BEGIN
  UPDATE attachment_sweeps SET at = NEW.closed_at, ref = CAST(NEW.id - 1 AS TEXT), within = '', behind = 1,
    moved = moved + 1
  WHERE name IN ('expired-items-video', 'expired-items-other', 'expired-comments-video', 'expired-comments-other')
    AND (at > NEW.closed_at OR (at = NEW.closed_at AND CAST(ref AS INTEGER) >= NEW.id));
  UPDATE attachment_sweeps SET behind = 1, moved = moved + 1
  WHERE NEW.closed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-29 days')
    AND name IN ('expired-items-video', 'expired-items-other', 'expired-comments-video', 'expired-comments-other');
END;
