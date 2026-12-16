-- #1445: decision log follow-ups from the #1327 reviews. The log stays append-only; nothing here changes what an entry
-- says.

-- 1. `decided_at` in one fixed width (`YYYY-MM-DDTHH:MM:SS.mmmZ`, what `decidedAtOf` writes since #1422). Rows written
-- before that hold GitHub's `…:SSZ`, which sorts after `…:SS.500Z` as text and so lists out of order. Rewriting the
-- same instant in the stored shape is the one update this migration makes: the append-only trigger is dropped for it
-- and recreated unchanged right after. From here an insert in any other shape is refused.
DROP TRIGGER decision_log_append_only_update;
-- The canonical shape is the one `strftime` writes back unchanged (D1 refuses a pattern match this long). A value it
-- cannot read stays as it is: none exists, since every writer parsed it as an instant.
UPDATE decision_log SET decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', decided_at)
WHERE strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS NOT NULL
  AND strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) IS NOT decided_at;
CREATE TRIGGER decision_log_append_only_update BEFORE UPDATE ON decision_log
WHEN NOT (
  OLD.epic_checked_at IS NULL AND NEW.epic_checked_at IS NOT NULL
    AND NEW.id IS OLD.id
    AND NEW.account_id IS OLD.account_id
    AND NEW.project_slug IS OLD.project_slug
    AND NEW.source IS OLD.source
    AND NEW.owner_decision_id IS OLD.owner_decision_id
    AND NEW.comment_id IS OLD.comment_id
    AND NEW.comment_url IS OLD.comment_url
    AND NEW.item_number IS OLD.item_number
    AND NEW.item_key IS OLD.item_key
    AND NEW.item_title IS OLD.item_title
    AND NEW.item_url IS OLD.item_url
    AND NEW.form IS OLD.form
    AND NEW.command IS OLD.command
    AND NEW.owner_said IS OLD.owner_said
    AND NEW.text IS OLD.text
    AND NEW.text_truncated IS OLD.text_truncated
    AND NEW.questions IS OLD.questions
    AND NEW.revision IS OLD.revision
    AND NEW.categories IS OLD.categories
    AND NEW.kind IS OLD.kind
    AND NEW.decided_by_kind IS OLD.decided_by_kind
    AND NEW.decided_by IS OLD.decided_by
    AND NEW.decided_by_user_id IS OLD.decided_by_user_id
    AND NEW.decided_at IS OLD.decided_at
    AND NEW.via IS OLD.via
    AND NEW.channel IS OLD.channel
    AND NEW.search_text IS OLD.search_text
    AND NEW.recorded_at IS OLD.recorded_at
)
BEGIN
  SELECT RAISE(ABORT, 'decision_log is append-only');
END;
CREATE TRIGGER decision_log_decided_at_shape BEFORE INSERT ON decision_log
WHEN strftime('%Y-%m-%dT%H:%M:%fZ', NEW.decided_at) IS NOT NEW.decided_at
BEGIN
  SELECT RAISE(ABORT, 'decision_log decided_at must be a UTC instant with milliseconds');
END;

-- 2. «Заменено» in the schema as in the API (defence in depth): two decisions of one account and one project, the
-- replacement decided strictly later. 0068's trigger admitted another project and an equal instant. Fixed-width
-- `decided_at` (above) makes the text comparison the instant comparison.
DROP TRIGGER decision_log_links_same_account;
CREATE TRIGGER decision_log_links_same_project BEFORE INSERT ON decision_log_links
WHEN NOT EXISTS (
  SELECT 1 FROM decision_log a JOIN decision_log b ON b.id = NEW.superseded_by
  WHERE a.id = NEW.decision_id AND a.account_id = NEW.account_id AND b.account_id = NEW.account_id
    AND b.project_slug = a.project_slug AND b.decided_at > a.decided_at
)
BEGIN
  SELECT RAISE(ABORT, 'decision_log_links must join two decisions of one project, the later replacing the earlier');
END;

-- 3. «Изменено после решения»: the GitHub comment behind an entry was edited after it was recorded. The entry keeps
-- the words as first written (owner decision on #1445); each edit GitHub reports is one marker row, never an update.
-- The hooks Worker is the only writer (`DecisionLogRepo.markEdited`), for a GitHub entry only.
CREATE TABLE decision_log_edits (
  id          INTEGER PRIMARY KEY,
  decision_id INTEGER NOT NULL REFERENCES decision_log (id),
  -- GitHub's `updated_at` of the edited comment, stored like `decided_at`.
  edited_at   TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', edited_at) IS edited_at),
  recorded_at TEXT NOT NULL,
  CHECK (id > 0)
);
CREATE UNIQUE INDEX decision_log_edits_once ON decision_log_edits (decision_id, edited_at);
CREATE TRIGGER decision_log_edits_github_only BEFORE INSERT ON decision_log_edits
WHEN NOT EXISTS (SELECT 1 FROM decision_log WHERE id = NEW.decision_id AND source = 'github')
BEGIN
  SELECT RAISE(ABORT, 'decision_log_edits marks a GitHub entry only');
END;
CREATE TRIGGER decision_log_edits_no_replace BEFORE INSERT ON decision_log_edits
WHEN EXISTS (SELECT 1 FROM decision_log_edits WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM decision_log_edits WHERE decision_id = NEW.decision_id AND edited_at = NEW.edited_at)
BEGIN
  SELECT RAISE(ABORT, 'decision_log_edits is append-only: the marker exists');
END;
CREATE TRIGGER decision_log_edits_append_only_update BEFORE UPDATE ON decision_log_edits
BEGIN
  SELECT RAISE(ABORT, 'decision_log_edits is append-only');
END;
CREATE TRIGGER decision_log_edits_never_deleted BEFORE DELETE ON decision_log_edits
BEGIN
  SELECT RAISE(ABORT, 'decision_log_edits is never deleted (#1327: no retention on any plan)');
END;
