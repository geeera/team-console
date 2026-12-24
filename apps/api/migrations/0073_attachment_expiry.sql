-- #1584: the expiry passes miss no file and catch up (ADR 0016 "Limits", docs/security/1555-file-attachments.md F20).
--
-- A pass walks holders in order from its cursor, so a holder that appears behind the cursor would never be judged.
-- Two can: a link that takes the id of a removed one (`attachment_links.id` has no AUTOINCREMENT, which would cost a
-- written row per link), and a task closed with an earlier time than the pass has reached (an import). Triggers move
-- the cursor back to just before them. Neither writes anything on the ordinary path.

-- The pass ended full: it goes on at the next hourly tick instead of the next day.
ALTER TABLE attachment_sweeps ADD COLUMN behind INTEGER NOT NULL DEFAULT 0 CHECK (behind IN (0, 1));
-- For the hourly question "is any behind?", which then reads no row on a quiet day. Not partial: SQLite would scan a
-- partial index, and even an empty scan counts as a row read. Its entry changes only when `behind` does.
CREATE INDEX attachment_sweeps_behind ON attachment_sweeps (behind);

-- SQLite gives the next link the highest id plus one, so a cursor never stands above the highest id left.
CREATE TRIGGER attachment_links_cursor_follows_removal
AFTER DELETE ON attachment_links
BEGIN
  UPDATE attachment_sweeps SET ref = CAST((SELECT COALESCE(MAX(id), 0) FROM attachment_links) AS TEXT)
  WHERE name IN ('expired-links-video', 'expired-links-other')
    AND CAST(ref AS INTEGER) > (SELECT COALESCE(MAX(id), 0) FROM attachment_links);
END;

-- Only an update can close a task that already holds files: one inserted closed gets its links later, and a link's own
-- days, counted from its sending, bring the pass to that file.
CREATE TRIGGER items_closing_moves_expiry_back
AFTER UPDATE OF closed_at ON items
WHEN NEW.closed_at IS NOT NULL AND NEW.closed_at IS NOT OLD.closed_at
BEGIN
  UPDATE attachment_sweeps SET at = NEW.closed_at, ref = CAST(NEW.id - 1 AS TEXT)
  WHERE name IN ('expired-items-video', 'expired-items-other')
    AND (at > NEW.closed_at OR (at = NEW.closed_at AND CAST(ref AS INTEGER) >= NEW.id));
END;
