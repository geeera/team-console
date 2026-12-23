-- #1476, #1483: decision log follow-ups from the #1445 reviews.

-- 1. The epic filter's title lookups (`DecisionLogRepo.epicsOf`) and the item filter seek one item's entries; without
-- this they walk the project's whole log. Each lookup takes the newest entry, and an index ends in the rowid (`id`),
-- so it needs no sort.
CREATE INDEX decision_log_item ON decision_log (project_slug, item_number);

-- 2. «Изменено после решения» must name the comment's newest edit, while the 50-marker cap (#1445 SECURITY,
-- `DECISION_LOG_EDIT_MARKERS_MAX`) keeps bounding what a repository writer can make the console store. So once an entry
-- holds the cap, its newest marker, and only that one, may move, and only to a later edit. Under the cap, and for every
-- other marker, the table stays append-only; nothing is ever deleted.
DROP TRIGGER decision_log_edits_append_only_update;
CREATE TRIGGER decision_log_edits_append_only_update BEFORE UPDATE ON decision_log_edits
WHEN NOT (
  NEW.id IS OLD.id
    AND NEW.decision_id IS OLD.decision_id
    AND NEW.edited_at > OLD.edited_at
    AND OLD.edited_at = (SELECT MAX(edited_at) FROM decision_log_edits WHERE decision_id = OLD.decision_id)
    AND (SELECT COUNT(*) FROM decision_log_edits WHERE decision_id = OLD.decision_id) >= 50
)
BEGIN
  SELECT RAISE(ABORT, 'decision_log_edits is append-only');
END;
