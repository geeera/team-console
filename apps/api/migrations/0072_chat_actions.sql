-- Actions from the PM chat (#1553, ADR 0011 "Amendment (#1553)", decisions 7–11). A `chat` job's one write beside its
-- replies is a row here, and every row consumes an owner message of the project: at most 3 per message and 5 per job,
-- counted by the triggers below inside the INSERT. Tier-A kinds run in the same batch as the row when the cited message
-- asks for that kind; every other row waits as a proposal for the owner's confirmation. Ids are ULIDs and timestamps
-- ISO 8601 UTC text, CHECKed as 0053's.

-- The kinds and how each may run, a lookup table like 0045's `job_kinds`: a new kind is one INSERT, and a kind inserted
-- without a tier is `console` — confirmed only through the console's own dialog, never by a word or a tap (d.10).
CREATE TABLE chat_action_kinds (
  kind TEXT PRIMARY KEY NOT NULL CHECK (length(kind) BETWEEN 1 AND 32 AND kind NOT GLOB '*[^a-z.-]*'),
  tier TEXT NOT NULL DEFAULT 'console' CHECK (tier IN ('tier-a', 'owner', 'console'))
);
INSERT INTO chat_action_kinds (kind, tier) VALUES
  ('item.create', 'tier-a'), ('item.edit', 'tier-a'), ('item.plan', 'tier-a'), ('comment.note', 'owner');

CREATE TABLE chat_actions (
  id                       TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id               TEXT NOT NULL REFERENCES accounts (id),
  project_slug             TEXT NOT NULL REFERENCES projects (slug),
  -- The live `chat` job that wrote the row; NULL only on a row an owner's own command word made (shape below).
  job_id                   TEXT REFERENCES jobs (id),
  -- The message that carries the receipt: the job's reply written in the same batch, or the owner's command itself.
  message_id               TEXT NOT NULL REFERENCES chat_messages (id),
  authorised_by_message_id TEXT NOT NULL REFERENCES chat_messages (id),
  kind                     TEXT NOT NULL REFERENCES chat_action_kinds (kind),
  -- Ids and numbers (`{"item": 12}`), what the target looked like (`{"version": 3}`), and enums or numbers of the
  -- change (`{"kind": "feature"}`, `{"sprint": 4}`, `{"move": "up"}`).
  target                   TEXT NOT NULL CHECK (json_valid(target) AND json_type(target) = 'object' AND length(target) <= 256),
  binding                  TEXT NOT NULL CHECK (json_valid(binding) AND json_type(binding) = 'object' AND length(binding) <= 256),
  change                   TEXT NOT NULL CHECK (json_valid(change) AND json_type(change) = 'object' AND length(change) <= 256),
  -- The PM's words (`title`, `body`), bounded by the tracker's caps in the route; scrubbable (the update guard).
  text                     TEXT CHECK (
    text IS NULL OR (json_valid(text) AND json_type(text) = 'object' AND length(CAST(text AS BLOB)) <= 524288)
  ),
  -- The work word of a Tier-A run, from a closed list; recorded and audited.
  matched_word             TEXT CHECK (matched_word IS NULL OR length(matched_word) BETWEEN 1 AND 32),
  state                    TEXT NOT NULL CHECK (state IN ('proposed', 'confirmed', 'executed', 'stale', 'dismissed')),
  confirmed_by_message_id  TEXT REFERENCES chat_messages (id),
  confirmed_by_user_id     TEXT CHECK (
    confirmed_by_user_id IS NULL
    OR (length(confirmed_by_user_id) = 26 AND confirmed_by_user_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*')
  ),
  -- A decision kind's `owner_decisions` row (a later slice); NULL until then.
  decision_id              INTEGER REFERENCES owner_decisions (id),
  -- The item an `item.create` made.
  result_item_number       INTEGER CHECK (result_item_number IS NULL OR result_item_number > 0),
  client_key               TEXT CHECK (
    client_key IS NULL OR (length(client_key) BETWEEN 8 AND 64 AND client_key NOT GLOB '*[^0-9A-Za-z:_-]*')
  ),
  created_at               TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  confirmed_at             TEXT CHECK (
    confirmed_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', confirmed_at) IS substr(confirmed_at, 1, 19) AND substr(confirmed_at, -1) = 'Z')
  ),
  ended_at                 TEXT CHECK (
    ended_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', ended_at) IS substr(ended_at, 1, 19) AND substr(ended_at, -1) = 'Z')
  ),
  -- Moves on every transition: the console pages state changes by it without a message being rewritten.
  changed_at               TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', changed_at) IS substr(changed_at, 1, 19) AND substr(changed_at, -1) = 'Z'
  ),
  CHECK ((state IN ('proposed', 'confirmed')) = (ended_at IS NULL)),
  CHECK (job_id IS NULL OR client_key IS NOT NULL),
  -- The guards below read `$.item`, so the item kinds have exactly that shape and a new item names nothing.
  CHECK (kind <> 'item.create' OR target = '{}'),
  CHECK (
    kind NOT IN ('item.edit', 'item.plan', 'comment.note')
    OR (
      json_type(target, '$.item') IS 'integer' AND json_extract(target, '$.item') > 0
      AND target = json_object('item', json_extract(target, '$.item'))
    )
  )
);
CREATE INDEX chat_actions_project ON chat_actions (project_slug, id);
CREATE INDEX chat_actions_changed ON chat_actions (project_slug, changed_at);
CREATE INDEX chat_actions_message ON chat_actions (message_id);
-- The caps count these inside the INSERT.
CREATE INDEX chat_actions_authorised_by ON chat_actions (authorised_by_message_id);
CREATE INDEX chat_actions_job ON chat_actions (job_id) WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX chat_actions_client_key ON chat_actions (project_slug, client_key) WHERE client_key IS NOT NULL;
-- One open proposal per (project, kind, target): a newer one ends the older first, in its own batch (d.11).
CREATE UNIQUE INDEX chat_actions_one_open ON chat_actions (project_slug, kind, target) WHERE state = 'proposed';

-- Tenant (ADR 0008): the row's account is its project's.
CREATE TRIGGER chat_actions_account_of_project
BEFORE INSERT ON chat_actions
WHEN NEW.account_id IS NOT (SELECT account_id FROM projects WHERE slug = NEW.project_slug)
BEGIN
  SELECT RAISE(ABORT, 'a chat action belongs to its project''s account');
END;

-- A job's row names a live `chat` job of the same project (0053's `chat_messages_pm_by_live_chat_job`).
CREATE TRIGGER chat_actions_by_live_chat_job
BEFORE INSERT ON chat_actions
WHEN NEW.job_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM jobs
  WHERE id = NEW.job_id AND project_slug = NEW.project_slug AND kind = 'chat' AND state IN ('claimed', 'running')
)
BEGIN
  SELECT RAISE(ABORT, 'a chat action is written by the project''s live chat job');
END;

-- Only an owner message of the same project, at most 30 minutes old with no exception, authorises a row.
CREATE TRIGGER chat_actions_authorised_by_owner
BEFORE INSERT ON chat_actions
WHEN NOT EXISTS (
  SELECT 1 FROM chat_messages
  WHERE id = NEW.authorised_by_message_id AND project_slug = NEW.project_slug AND author_kind = 'owner'
    AND created_at <= NEW.created_at AND julianday(NEW.created_at) - julianday(created_at) <= 30.0 / 1440.0
)
BEGIN
  SELECT RAISE(ABORT, 'a chat action is authorised by a recent owner message of its project');
END;

-- The receipt: a job's row is carried by a reply of that job, an owner command's row by the command itself.
CREATE TRIGGER chat_actions_receipt
BEFORE INSERT ON chat_actions
WHEN NOT (
  CASE WHEN NEW.job_id IS NULL THEN NEW.message_id = NEW.authorised_by_message_id
  ELSE EXISTS (
    SELECT 1 FROM chat_messages
    WHERE id = NEW.message_id AND project_slug = NEW.project_slug AND author_kind = 'pm' AND job_id = NEW.job_id
  ) END
)
BEGIN
  SELECT RAISE(ABORT, 'a chat action is carried by its own message');
END;

-- The caps, counted inside the INSERT so two concurrent writes cannot both pass them.
CREATE TRIGGER chat_actions_message_cap
BEFORE INSERT ON chat_actions
WHEN (SELECT count(*) FROM chat_actions WHERE authorised_by_message_id = NEW.authorised_by_message_id) >= 3
BEGIN
  SELECT RAISE(ABORT, 'a chat message authorises at most 3 chat actions');
END;

CREATE TRIGGER chat_actions_job_cap
BEFORE INSERT ON chat_actions
WHEN NEW.job_id IS NOT NULL AND (SELECT count(*) FROM chat_actions WHERE job_id = NEW.job_id) >= 5
BEGIN
  SELECT RAISE(ABORT, 'a chat job writes at most 5 chat actions');
END;

-- Every guard below is `NOT COALESCE(…, 0)`: a NULL anywhere in the condition refuses, never admits.

-- How a row may start. A job's row is a proposal, or `executed` only for a Tier-A kind with the matched word and, for
-- an edit or a plan, an item without the owner's approval. A row without a job is an owner's command (D-c): executed at
-- once, confirmed by the very message that authorised and carries it, and never a console-confirm-only kind.
CREATE TRIGGER chat_actions_inserted_state
BEFORE INSERT ON chat_actions
WHEN NOT COALESCE((
  NEW.confirmed_at IS NULL AND NEW.decision_id IS NULL AND (
    (
      NEW.job_id IS NOT NULL AND NEW.state = 'proposed' AND NEW.matched_word IS NULL
      AND NEW.confirmed_by_message_id IS NULL AND NEW.confirmed_by_user_id IS NULL AND NEW.result_item_number IS NULL
    )
    OR (
      NEW.job_id IS NOT NULL AND NEW.state = 'executed' AND NEW.matched_word IS NOT NULL
      AND NEW.confirmed_by_message_id IS NULL AND NEW.confirmed_by_user_id IS NULL
      AND (SELECT tier FROM chat_action_kinds WHERE kind = NEW.kind) = 'tier-a'
      AND (NEW.kind = 'item.create') = (NEW.result_item_number IS NOT NULL)
      AND NOT (
        NEW.kind IN ('item.edit', 'item.plan') AND EXISTS (
          SELECT 1 FROM items
          WHERE project_slug = NEW.project_slug AND number = json_extract(NEW.target, '$.item') AND approved_at IS NOT NULL
        )
      )
    )
    OR (
      NEW.job_id IS NULL AND NEW.state = 'executed'
      AND NEW.confirmed_by_message_id IS NEW.authorised_by_message_id
      AND NEW.message_id IS NEW.authorised_by_message_id
      AND (SELECT tier FROM chat_action_kinds WHERE kind = NEW.kind) IN ('tier-a', 'owner')
    )
  )
), 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat action starts as a proposal or a permitted run');
END;

-- `INSERT OR REPLACE` would rewrite a row without an UPDATE trigger firing (0018's `*_never_replaced`).
CREATE TRIGGER chat_actions_never_replaced
BEFORE INSERT ON chat_actions
WHEN EXISTS (
  SELECT 1 FROM chat_actions
  WHERE id = NEW.id OR (NEW.client_key IS NOT NULL AND project_slug = NEW.project_slug AND client_key = NEW.client_key)
)
BEGIN
  SELECT RAISE(ABORT, 'a chat action is never replaced');
END;

-- Every update is one of two: a forward transition, or the scrub of the text. The identity of the row never changes;
-- a confirmer, a confirmation time, a decision and a made item are set once; a confirmer is an owner message of the
-- project written after the action or an owner of the account, and never confirms a console-confirm-only kind, by word
-- or by tap (D-d); the slice that brings the first such kind also brings its way through here. A run that is not Tier A at
-- insert names a confirmer. The scrub turns each member of the text into `[scrubbed]` and changes nothing else.
CREATE TRIGGER chat_actions_update_guard
BEFORE UPDATE ON chat_actions
WHEN NOT COALESCE((
  NEW.id IS OLD.id AND NEW.account_id = OLD.account_id AND NEW.project_slug = OLD.project_slug
  AND NEW.job_id IS OLD.job_id AND NEW.message_id = OLD.message_id
  AND NEW.authorised_by_message_id = OLD.authorised_by_message_id AND NEW.kind = OLD.kind
  AND NEW.target = OLD.target AND NEW.binding = OLD.binding AND NEW.change = OLD.change
  AND NEW.matched_word IS OLD.matched_word AND NEW.client_key IS OLD.client_key AND NEW.created_at = OLD.created_at
  AND (
    (
      OLD.text IS NOT NULL
      AND NEW.text IS (SELECT json_group_object(key, '[scrubbed]') FROM json_each(OLD.text))
      AND NEW.state IS OLD.state AND NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id
      AND NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id AND NEW.decision_id IS OLD.decision_id
      AND NEW.result_item_number IS OLD.result_item_number AND NEW.confirmed_at IS OLD.confirmed_at
      AND NEW.ended_at IS OLD.ended_at AND NEW.changed_at IS OLD.changed_at
    )
    OR (
      NEW.text IS OLD.text
      AND (
        (OLD.state = 'proposed' AND NEW.state IN ('confirmed', 'executed', 'stale', 'dismissed'))
        OR (OLD.state = 'confirmed' AND NEW.state IN ('executed', 'stale'))
      )
      AND NEW.changed_at >= OLD.changed_at
      AND (OLD.confirmed_by_message_id IS NULL OR NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id)
      AND (OLD.confirmed_by_user_id IS NULL OR NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id)
      AND (OLD.confirmed_at IS NULL OR NEW.confirmed_at IS OLD.confirmed_at)
      AND (OLD.decision_id IS NULL OR NEW.decision_id IS OLD.decision_id)
      AND (OLD.result_item_number IS NULL OR NEW.result_item_number IS OLD.result_item_number)
      AND (NEW.result_item_number IS OLD.result_item_number OR NEW.state = 'executed')
      AND (
        NEW.state IN ('confirmed', 'executed')
        OR (NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id AND NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id)
      )
      AND (
        NEW.state NOT IN ('confirmed', 'executed')
        OR (
          (NEW.confirmed_by_message_id IS NOT NULL OR NEW.confirmed_by_user_id IS NOT NULL)
          AND (SELECT tier FROM chat_action_kinds WHERE kind = NEW.kind) IN ('tier-a', 'owner')
        )
      )
      -- The fixed id is the environment owner's (`OWNER_USER_ID`), whose user row may not exist (0018).
      AND (
        NEW.confirmed_by_user_id IS OLD.confirmed_by_user_id
        OR NEW.confirmed_by_user_id = '01M6YSNJ000000000000000002'
        OR EXISTS (
          SELECT 1 FROM account_members
          WHERE account_id = NEW.account_id AND user_id = NEW.confirmed_by_user_id AND role = 'owner'
        )
      )
      AND (
        NEW.confirmed_by_message_id IS OLD.confirmed_by_message_id
        OR EXISTS (
          SELECT 1 FROM chat_messages
          WHERE id = NEW.confirmed_by_message_id AND project_slug = NEW.project_slug AND author_kind = 'owner'
            AND created_at > NEW.created_at
        )
      )
    )
  )
), 0)
BEGIN
  SELECT RAISE(ABORT, 'a chat action moves forward only');
END;

-- Deleted with its account (0047's pattern), before the messages it references: 0053's trigger is recreated so the
-- order is fixed in one trigger rather than left to the order SQLite fires two of them in.
DROP TRIGGER accounts_delete_chat_messages;
CREATE TRIGGER accounts_delete_chat_messages
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM chat_actions WHERE account_id = OLD.id;
  DELETE FROM chat_messages WHERE account_id = OLD.id;
END;
