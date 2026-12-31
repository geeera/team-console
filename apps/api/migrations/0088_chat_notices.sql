-- The team's own lines in the PM chat (#1553 slice 5a, ADR 0011 "As built (slice 5a)", threat model N1-N9): the
-- console writes a short notice into the project's thread on a closed list of events, worded by the console from the
-- kind and enums alone, with no model turn. A notice is not a `chat_messages` row: it has no author, never answers an
-- owner message, can never be cited as `authorisedBy` (0072 references `chat_messages`) and leaves `unansweredSql` as
-- it is. Rows ride in their event's own batch, so every writer's INSERT restates the CHECKs below in its WHERE and a
-- notice that does not fit is not written, never an error that would undo the event (S2).

-- The kinds, a lookup table like 0072's `chat_action_kinds`: a new kind is one INSERT.
CREATE TABLE chat_notice_kinds (
  kind TEXT PRIMARY KEY NOT NULL CHECK (length(kind) BETWEEN 1 AND 32 AND kind NOT GLOB '*[^a-z.-]*')
);
INSERT INTO chat_notice_kinds (kind) VALUES ('run.ended'), ('run.waiting'), ('team.paused'), ('question.opened');

CREATE TABLE chat_notices (
  id           TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id   TEXT NOT NULL REFERENCES accounts (id),
  project_slug TEXT NOT NULL REFERENCES projects (slug),
  kind         TEXT NOT NULL REFERENCES chat_notice_kinds (kind),
  -- One message per group: `run-ended:<run>`, `run-waiting:<run>:<step>`, `team-paused:<paused_at>`,
  -- `question:<ask>` (the first ask of a group of questions).
  group_key    TEXT NOT NULL CHECK (length(group_key) BETWEEN 1 AND 128 AND group_key NOT GLOB '*[^A-Za-z0-9:_.-]*'),
  -- Item numbers, ask ids, run and step ids, enums, instants and a job id (S6); never text, money or a runner's name.
  payload      TEXT NOT NULL CHECK (
    json_valid(payload) AND json_type(payload) = 'object' AND length(CAST(payload AS BLOB)) <= 4096
  ),
  created_at   TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  -- Moves when a later event joins the group; the console re-reads a grown notice by it.
  updated_at   TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', updated_at) IS substr(updated_at, 1, 19) AND substr(updated_at, -1) = 'Z'
  )
);
-- The thread's page window, the status's newest change, a group's lookup and the hourly cap's count.
CREATE INDEX chat_notices_thread ON chat_notices (project_slug, id);
CREATE INDEX chat_notices_updated ON chat_notices (project_slug, updated_at);
CREATE UNIQUE INDEX chat_notices_group ON chat_notices (project_slug, group_key);
CREATE INDEX chat_notices_kind ON chat_notices (project_slug, kind, created_at);

-- Tenant (ADR 0008): the row's account is its project's (0053's pattern). Writers take both from `projects`.
CREATE TRIGGER chat_notices_account_of_project
BEFORE INSERT ON chat_notices
WHEN NEW.account_id IS NOT (SELECT account_id FROM projects WHERE slug = NEW.project_slug)
BEGIN
  SELECT RAISE(ABORT, 'a chat notice belongs to its project''s account');
END;

-- A grown group changes its payload and `updated_at` and nothing else. Whether the group is still open is the
-- writer's WHERE, never this trigger's, so a late event can never abort the batch it rides in.
CREATE TRIGGER chat_notices_append_only_update
BEFORE UPDATE ON chat_notices
WHEN NOT (
  NEW.id = OLD.id AND NEW.account_id = OLD.account_id AND NEW.project_slug = OLD.project_slug
  AND NEW.kind = OLD.kind AND NEW.group_key = OLD.group_key AND NEW.created_at = OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'a chat notice keeps its identity');
END;

-- `INSERT OR REPLACE` would rewrite a row through its id or its group without an UPDATE trigger firing (0018's
-- `*_never_replaced`). Writers insert with `WHERE NOT EXISTS` on both, so this never fires for them.
CREATE TRIGGER chat_notices_never_replaced
BEFORE INSERT ON chat_notices
WHEN EXISTS (
  SELECT 1 FROM chat_notices
  WHERE id = NEW.id OR (project_slug = NEW.project_slug AND group_key = NEW.group_key)
)
BEGIN
  SELECT RAISE(ABORT, 'a chat notice is never replaced');
END;

-- Deleted with its account (0053's pattern); `ChatNoticesRepo` holds no DELETE (S12). Projects are archived, never
-- deleted, so nothing hangs on `projects`.
CREATE TRIGGER accounts_delete_chat_notices
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM chat_notices WHERE account_id = OLD.id;
END;

-- The owner's switch (S9): `on` writes and later pushes, `quiet` writes without a push, `off` writes nothing.
ALTER TABLE projects ADD COLUMN chat_notices TEXT NOT NULL DEFAULT 'on' CHECK (chat_notices IN ('on', 'quiet', 'off'));
