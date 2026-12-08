-- PM chat on the console (#17, ADR 0011; ADR 0006 Phase 4 row). A message is a row the identity that owns it writes:
-- an owner row from an owner identity, a `pm` row only from the project's own live `chat` job. Text is data for the PM
-- model and for the console (threat model C1/C8): it never enters a prompt. Ids are ULIDs (time-ordered, so the id is
-- the paging cursor) and timestamps ISO 8601 UTC text, CHECKed as 0049's.

CREATE TABLE chat_messages (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  project_slug   TEXT NOT NULL REFERENCES projects (slug),
  author_kind    TEXT NOT NULL CHECK (author_kind IN ('owner', 'pm')),
  -- The owner user who wrote it; NULL for a `pm` row, the Access owner before the identity link and the local bypass.
  -- An id, not a REFERENCES: the thread keeps the message whatever happens to the user row, and an append-only row
  -- cannot be updated to follow it.
  author_user_id TEXT CHECK (
    author_user_id IS NULL OR (length(author_user_id) = 26 AND author_user_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*')
  ),
  -- The `chat` job that wrote a `pm` row (its token is the author); NULL on an owner row, by the table CHECK below.
  job_id         TEXT REFERENCES jobs (id),
  -- Bounded twice, as `CHAT_BODY_MAX_CHARS`/`CHAT_BODY_MAX_BYTES` of @shared/contracts. `[scrubbed]` is the one
  -- rewrite the update guard admits (0043's pattern), so a pasted secret can be masked later.
  body           TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000 AND length(CAST(body AS BLOB)) <= 16384),
  -- The sender's idempotency key (the console's per-send ULID; a job's `<jobId>:<n>`): a replay answers the first row.
  -- Kept on the row rather than in `idempotency_keys`, whose `result_kind` CHECK (0019) would need a rebuild.
  client_key     TEXT CHECK (
    client_key IS NULL OR (length(client_key) BETWEEN 8 AND 64 AND client_key NOT GLOB '*[^0-9A-Za-z:_-]*')
  ),
  created_at     TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  CHECK ((author_kind = 'pm') = (job_id IS NOT NULL)),
  CHECK (author_kind = 'owner' OR author_user_id IS NULL)
);
-- The thread in both directions and the "unanswered" seek (the newest `pm` row of a project).
CREATE INDEX chat_messages_thread ON chat_messages (project_slug, id);
CREATE INDEX chat_messages_pm ON chat_messages (project_slug, author_kind, id);
-- The per-job reply cap is counted inside the reply's INSERT.
CREATE INDEX chat_messages_job ON chat_messages (job_id) WHERE job_id IS NOT NULL;
-- One send per key per project (an owner's double tap, a job's retried POST).
CREATE UNIQUE INDEX chat_messages_client_key ON chat_messages (project_slug, client_key) WHERE client_key IS NOT NULL;

-- Tenant (ADR 0008): the row's account is its project's, always (0022's `jobs` pattern).
CREATE TRIGGER chat_messages_account_of_project
BEFORE INSERT ON chat_messages
WHEN NEW.account_id IS NOT (SELECT account_id FROM projects WHERE slug = NEW.project_slug)
BEGIN
  SELECT RAISE(ABORT, 'a chat message belongs to its project''s account');
END;

-- A `pm` row names a live `chat` job of the same project: the schema's fence beside the route's (threat model C2).
CREATE TRIGGER chat_messages_pm_by_live_chat_job
BEFORE INSERT ON chat_messages
WHEN NEW.author_kind = 'pm' AND NOT EXISTS (
  SELECT 1 FROM jobs
  WHERE id = NEW.job_id AND project_slug = NEW.project_slug AND kind = 'chat' AND state IN ('claimed', 'running')
)
BEGIN
  SELECT RAISE(ABORT, 'a PM reply is written by the project''s live chat job');
END;

-- Append-only but for the scrub marker in `body`: every other column is kept (0043's `comments` pattern).
CREATE TRIGGER chat_messages_append_only_update
BEFORE UPDATE ON chat_messages
WHEN NOT (
  NEW.body = '[scrubbed]' AND OLD.body IS NOT '[scrubbed]'
  AND NEW.id = OLD.id AND NEW.account_id = OLD.account_id AND NEW.project_slug = OLD.project_slug
  AND NEW.author_kind = OLD.author_kind AND NEW.author_user_id IS OLD.author_user_id AND NEW.job_id IS OLD.job_id
  AND NEW.client_key IS OLD.client_key AND NEW.created_at = OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'a chat message is append-only');
END;

-- `INSERT OR REPLACE` would rewrite a row through its id or its client key without an UPDATE trigger firing (0018's
-- `*_never_replaced`). The writer therefore inserts with `WHERE NOT EXISTS` and reads `changes()`.
CREATE TRIGGER chat_messages_never_replaced
BEFORE INSERT ON chat_messages
WHEN EXISTS (
  SELECT 1 FROM chat_messages
  WHERE id = NEW.id OR (NEW.client_key IS NOT NULL AND project_slug = NEW.project_slug AND client_key = NEW.client_key)
)
BEGIN
  SELECT RAISE(ABORT, 'a chat message is append-only');
END;

-- Deleted with its account (0047's pattern). Projects are archived, never deleted, so nothing hangs on `projects`.
CREATE TRIGGER accounts_delete_chat_messages
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM chat_messages WHERE account_id = OLD.id;
END;
