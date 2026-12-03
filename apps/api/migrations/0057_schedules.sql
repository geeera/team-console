-- Scheduled start of a team run (#1037, #633 slice 4; ADR 0006 Phase 4 `schedules`, narrowed by owner decisions Q1–Q7):
-- one row per project, since a schedule only ever starts a console run (no per-kind rows). `entries` is the JSON the
-- contract's `checkScheduleInput` accepted (weekdays + local `HH:MM`), in `timezone`. `SchedulesRepo` is the only
-- reader and writer. A Cron tick claims a slot by moving `last_slot_at` forward (compare-and-set), so one slot fires
-- at most once; `last_outcome` is `started` or the skip's reason, `error` until the tick records the result.
-- `accepted_risk_at` is the owner's consent to unattended use on a `subscription` access source (Q4); the Team
-- settings save clears it and switches the schedule off when the project moves to `subscription` without it.
CREATE TABLE schedules (
  project_slug     TEXT PRIMARY KEY REFERENCES projects (slug),
  account_id       TEXT NOT NULL REFERENCES accounts (id),
  enabled          INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  timezone         TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  entries          TEXT NOT NULL CHECK (
    json_valid(entries) AND json_type(entries) = 'array' AND json_array_length(entries) <= 7
    AND (enabled = 0 OR json_array_length(entries) >= 1)
  ),
  accepted_risk_at TEXT CHECK (
    accepted_risk_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', accepted_risk_at) IS substr(accepted_risk_at, 1, 19)
      AND substr(accepted_risk_at, -1) = 'Z')
  ),
  updated_at       TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', updated_at) IS substr(updated_at, 1, 19) AND substr(updated_at, -1) = 'Z'
  ),
  updated_by       TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 255),
  last_slot_at     TEXT CHECK (
    last_slot_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', last_slot_at) IS substr(last_slot_at, 1, 19) AND substr(last_slot_at, -1) = 'Z')
  ),
  last_fired_at    TEXT CHECK (
    last_fired_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', last_fired_at) IS substr(last_fired_at, 1, 19)
      AND substr(last_fired_at, -1) = 'Z')
  ),
  last_outcome     TEXT CHECK (
    last_outcome IS NULL OR last_outcome IN (
      'started', 'run-active', 'paused', 'no-runner', 'late', 'access-source-hosted', 'error'
    )
  ),
  CHECK ((last_slot_at IS NULL) = (last_fired_at IS NULL) AND (last_slot_at IS NULL) = (last_outcome IS NULL))
);

-- The due scan of the Cron reads enabled rows only.
CREATE INDEX schedules_enabled ON schedules (enabled) WHERE enabled = 1;

CREATE TRIGGER schedules_account_is_projects
BEFORE INSERT ON schedules
WHEN NOT EXISTS (SELECT 1 FROM projects WHERE slug = NEW.project_slug AND account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'schedules.account_id must be the project''s account');
END;

CREATE TRIGGER schedules_identity_kept
BEFORE UPDATE OF project_slug, account_id ON schedules
BEGIN
  SELECT RAISE(ABORT, 'schedules keep their project');
END;

-- A slot only moves forward: a late or replayed tick never re-opens one already acted on.
CREATE TRIGGER schedules_slot_forward
BEFORE UPDATE OF last_slot_at ON schedules
WHEN OLD.last_slot_at IS NOT NULL AND (NEW.last_slot_at IS NULL OR NEW.last_slot_at < OLD.last_slot_at)
BEGIN
  SELECT RAISE(ABORT, 'schedules.last_slot_at only moves forward');
END;

-- REPLACE (and an upsert) would bypass the UPDATE triggers; the writer inserts with `WHERE NOT EXISTS`, then updates.
CREATE TRIGGER schedules_never_replaced
BEFORE INSERT ON schedules
WHEN EXISTS (SELECT 1 FROM schedules WHERE project_slug = NEW.project_slug)
BEGIN
  SELECT RAISE(ABORT, 'a schedule is never replaced');
END;
