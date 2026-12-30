-- The kinds a runner's release does not run (#1734), learned from its own `kind-not-run` refusals and forgotten when it
-- starts again (`RunnerRefusedKindsRepo`, the only writer). Advisory: it holds work back from a runner that refuses it
-- and never authorises anything.
CREATE TABLE runner_refused_kinds (
  runner_id  TEXT NOT NULL REFERENCES runners (id),
  kind       TEXT NOT NULL REFERENCES job_kinds (kind),
  refused_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', refused_at) IS substr(refused_at, 1, 19) AND substr(refused_at, -1) = 'Z'
  ),
  PRIMARY KEY (runner_id, kind)
) WITHOUT ROWID;

CREATE TRIGGER runners_revoke_refused_kinds
AFTER UPDATE OF revoked_at ON runners
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM runner_refused_kinds WHERE runner_id = NEW.id;
END;
CREATE TRIGGER runners_delete_refused_kinds
BEFORE DELETE ON runners
BEGIN
  DELETE FROM runner_refused_kinds WHERE runner_id = OLD.id;
END;

-- A schedule's `last_outcome` gains `kind-not-run`: a CHECK, so the table is rebuilt by copy, as in 0078.
CREATE TABLE schedules_rebuild AS SELECT * FROM schedules;
DROP TABLE schedules;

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
      'started', 'run-active', 'paused', 'no-runner', 'late', 'access-source-hosted', 'account-stopped',
      'kind-not-run', 'error'
    )
  ),
  CHECK ((last_slot_at IS NULL) = (last_fired_at IS NULL) AND (last_slot_at IS NULL) = (last_outcome IS NULL))
);
INSERT INTO schedules (
  project_slug, account_id, enabled, timezone, entries, accepted_risk_at, updated_at, updated_by, last_slot_at,
  last_fired_at, last_outcome
)
SELECT
  project_slug, account_id, enabled, timezone, entries, accepted_risk_at, updated_at, updated_by, last_slot_at,
  last_fired_at, last_outcome
FROM schedules_rebuild;
DROP TABLE schedules_rebuild;

-- 0057's index and triggers, as 0078 left them.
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
