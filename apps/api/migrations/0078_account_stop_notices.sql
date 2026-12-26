-- "Stop everything" (#1559, docs/security/1559-stop-everything.md): a notice kind for a stop and a resume of the account's
-- work, and a schedule outcome for a slot the stop held. Both are CHECKs, which SQLite cannot alter, so the two tables
-- are rebuilt as 0052 did. Every row, trigger and index comes back as it was; only those CHECKs widen.

-- See 0052: the rows wait in a plain copy, and the table is created again under its own name, never renamed.
PRAGMA defer_foreign_keys = true;

CREATE TABLE account_notices_rebuild AS SELECT * FROM account_notices;
DROP TABLE account_notices;

CREATE TABLE account_notices (
  id         TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id TEXT NOT NULL REFERENCES accounts (id),
  kind       TEXT NOT NULL CHECK (kind IN ('runner.scope_serving', 'runner.scope_widened', 'account.stop')),
  -- `created:<slug>`, `subscription:<slug>:<revision>`, `enrolled:<runner>`, `rescoped:<runner>:<epoch ms>`,
  -- `stopped:<stop>` or `resumed:<stop>`.
  dedupe_key TEXT NOT NULL CHECK (
    length(dedupe_key) BETWEEN 1 AND 255 AND dedupe_key GLOB '[a-z0-9]*' AND dedupe_key NOT GLOB '*[^a-z0-9:._-]*'
  ),
  -- The fixed shape per kind (`isAccountNoticePayload` of @shared/contracts is the first fence). No runner names or
  -- ids in either: those stay in the audit row. `runner.scope_widened` lists 1–10 project slugs and counts them all.
  payload    TEXT NOT NULL CHECK (
    json_valid(payload) AND json_type(payload) = 'object' AND length(CAST(payload AS BLOB)) <= 1024
    AND (
      (
        kind = 'runner.scope_serving'
        AND json_type(payload, '$.projectSlug') = 'text'
        AND json_extract(payload, '$.trigger') IN ('created', 'subscription')
        AND json_type(payload, '$.runnerCount') = 'integer'
        AND json_extract(payload, '$.runnerCount') BETWEEN 1 AND 10000
      )
      OR (
        kind = 'runner.scope_widened'
        AND json_extract(payload, '$.trigger') IN ('enrolled', 'rescoped')
        AND json_type(payload, '$.projectSlugs') = 'array'
        AND json_array_length(payload, '$.projectSlugs') BETWEEN 1 AND 10
        -- A CHECK takes no subquery, so not every element is typed here; the first is, and the repo checks them all.
        AND json_type(payload, '$.projectSlugs[0]') = 'text'
        AND json_type(payload, '$.projectCount') = 'integer'
        AND json_extract(payload, '$.projectCount') BETWEEN json_array_length(payload, '$.projectSlugs') AND 10000
      )
      -- Only which of the two happened: who pressed stays in the audit row and on the stop itself.
      -- `IS`, since a CHECK lets NULL through and a missing key extracts as NULL.
      OR (
        kind = 'account.stop'
        AND (json_extract(payload, '$.trigger') IS 'stopped' OR json_extract(payload, '$.trigger') IS 'resumed')
      )
    )
  ),
  created_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  UNIQUE (account_id, dedupe_key)
);
-- Before any trigger exists on the new table: the rows were admitted once and are copied as they are.
INSERT INTO account_notices (id, account_id, kind, dedupe_key, payload, created_at)
SELECT id, account_id, kind, dedupe_key, payload, created_at FROM account_notices_rebuild;
DROP TABLE account_notices_rebuild;

CREATE INDEX account_notices_account ON account_notices (account_id, created_at);

-- 0050's triggers on this table, unchanged.
CREATE TRIGGER account_notices_identity_kept
BEFORE UPDATE ON account_notices
BEGIN
  SELECT RAISE(ABORT, 'a notice keeps its identity');
END;
CREATE TRIGGER account_notices_never_replaced
BEFORE INSERT ON account_notices
WHEN EXISTS (
  SELECT 1 FROM account_notices
  WHERE id = NEW.id OR (account_id = NEW.account_id AND dedupe_key = NEW.dedupe_key)
)
BEGIN
  SELECT RAISE(ABORT, 'a notice keeps its identity');
END;
CREATE TRIGGER account_notices_delete_reads
BEFORE DELETE ON account_notices
BEGIN
  DELETE FROM account_notice_reads WHERE notice_id = OLD.id;
END;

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
      'started', 'run-active', 'paused', 'no-runner', 'late', 'access-source-hosted', 'account-stopped', 'error'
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

-- 0057's index and triggers, unchanged.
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
