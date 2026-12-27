-- A notice kind for a runner that refused a project's repository (#1612). The kind is a CHECK, which SQLite cannot alter, so
-- the table is rebuilt as 0078 did. Every row, trigger and index comes back as it was; only that CHECK widens.

-- See 0052: the rows wait in a plain copy, and the table is created again under its own name, never renamed.
PRAGMA defer_foreign_keys = true;

CREATE TABLE account_notices_rebuild AS SELECT * FROM account_notices;
DROP TABLE account_notices;

CREATE TABLE account_notices (
  id         TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id TEXT NOT NULL REFERENCES accounts (id),
  kind       TEXT NOT NULL CHECK (kind IN ('runner.scope_serving', 'runner.scope_widened', 'account.stop', 'runner.repository_refused')),
  -- `created:<slug>`, `subscription:<slug>:<revision>`, `enrolled:<runner>`, `rescoped:<runner>:<epoch ms>`,
  -- `stopped:<stop>`, `resumed:<stop>` or `<refusal>:<slug>:<day>`.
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
      -- No repository name: the project's page names the one the console holds.
      OR (
        kind = 'runner.repository_refused'
        AND json_type(payload, '$.projectSlug') IS 'text'
        AND (
          json_extract(payload, '$.trigger') IS 'repository-changed'
          OR json_extract(payload, '$.trigger') IS 'repository-owner-changed'
        )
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
