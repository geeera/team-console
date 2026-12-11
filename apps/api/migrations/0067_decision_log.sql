-- #1327: the decision log — every owner decision of every project, in both tracker modes, searchable, append-only
-- and never trimmed by retention (owner decision 2026-12-09, #1332: history is never a paid feature).
-- Tracker mode writes a row in the same batch as its `owner_decisions` row (the authority there); GitHub mode writes
-- one from the console's own answer comment, the webhook (an owner comment typed on GitHub) or the import (#1327 S4).
-- `DecisionLogRepo.appendStatements` is the only writer; it computes `search_text` itself.
CREATE TABLE decision_log (
  id                  INTEGER PRIMARY KEY,
  account_id          TEXT NOT NULL REFERENCES accounts (id),
  project_slug        TEXT NOT NULL REFERENCES projects (slug),
  source              TEXT NOT NULL CHECK (source IN ('tracker', 'github')),
  owner_decision_id   INTEGER UNIQUE REFERENCES owner_decisions (id),
  comment_id          INTEGER,
  comment_url         TEXT CHECK (comment_url IS NULL OR length(comment_url) <= 1024),
  item_number         INTEGER NOT NULL CHECK (item_number > 0),
  item_key            TEXT CHECK (item_key IS NULL OR length(item_key) <= 64),
  item_title          TEXT NOT NULL DEFAULT '' CHECK (length(item_title) <= 300),
  item_url            TEXT CHECK (item_url IS NULL OR length(item_url) <= 1024),
  -- The parent at decision time, set once (from NULL) by the tracker writer or the later epic backfill.
  epic_number         INTEGER,
  epic_checked_at     TEXT,
  form                TEXT NOT NULL CHECK (form IN ('tracker', 'decision', 'head-only', 'legacy', 'plain')),
  command             TEXT NOT NULL CHECK (command IN ('approve', 'reject', 'go', 'no-go', 'done', 'override')),
  owner_said          TEXT NOT NULL DEFAULT '' CHECK (length(owner_said) <= 2000),
  text                TEXT NOT NULL DEFAULT '' CHECK (length(text) <= 2000),
  text_truncated      INTEGER NOT NULL DEFAULT 0 CHECK (text_truncated IN (0, 1)),
  -- DecidedQuestion[] JSON with `n` for `number` (0065's stored shape).
  questions           TEXT,
  revision            TEXT CHECK (revision IS NULL OR (length(revision) = 64 AND revision NOT GLOB '*[^0-9a-f]*')),
  categories          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(categories) AND json_type(categories) = 'array'),
  kind                TEXT CHECK (kind IS NULL OR kind IN ('money', 'scope', 'release', 'access', 'legal', 'design')),
  decided_by_kind     TEXT NOT NULL CHECK (decided_by_kind IN ('owner', 'approver')),
  -- Display only: authorisation and provenance read `decided_by_user_id`.
  decided_by          TEXT NOT NULL CHECK (length(decided_by) <= 100),
  decided_by_user_id  TEXT,
  decided_at          TEXT NOT NULL,
  via                 TEXT NOT NULL CHECK (via IN ('web', 'push', 'github', 'import')),
  channel             TEXT CHECK (channel IS NULL OR channel IN ('team console', 'hub chat', 'team chat', 'other')),
  -- Normalised stems (`decisionSearchTextOf`), never returned by the API.
  search_text         TEXT NOT NULL CHECK (length(search_text) <= 8192),
  recorded_at         TEXT NOT NULL,
  CHECK ((source = 'tracker') = (owner_decision_id IS NOT NULL)),
  CHECK ((source = 'github') = (comment_id IS NOT NULL)),
  CHECK (via <> 'import' OR source = 'github'),
  CHECK ((questions IS NULL) OR (revision IS NOT NULL AND command = 'approve'))
);

-- 0065's question-set shape, for `questions` here.
CREATE TRIGGER decision_log_questions_shape
BEFORE INSERT ON decision_log
WHEN NEW.questions IS NOT NULL AND (
        NOT json_valid(NEW.questions) OR json_type(NEW.questions) IS NOT 'array'
        OR json_array_length(NEW.questions) NOT BETWEEN 1 AND 20 OR length(NEW.questions) > 65536
        OR EXISTS (
          SELECT 1 FROM json_each(NEW.questions) q
          WHERE json_type(q.value, '$.n') IS NOT 'integer'
             OR json_type(q.value, '$.text') IS NOT 'text'
             OR length(json_extract(q.value, '$.text')) NOT BETWEEN 1 AND 500
             OR json_type(q.value, '$.options') IS NOT 'array'
             OR json_array_length(q.value, '$.options') NOT BETWEEN 2 AND 8
             OR json_type(q.value, '$.recommended') IS NOT 'text'
             OR json_extract(q.value, '$.recommended') NOT GLOB '[a-h]'
             OR json_type(q.value, '$.chosen') IS NOT 'text'
             OR json_extract(q.value, '$.chosen') NOT GLOB '[a-h]'
             OR EXISTS (
               SELECT 1 FROM json_each(q.value, '$.options') o
               WHERE json_type(o.value, '$.letter') IS NOT 'text'
                  OR json_extract(o.value, '$.letter') NOT GLOB '[a-h]'
                  OR json_type(o.value, '$.text') IS NOT 'text'
                  OR length(json_extract(o.value, '$.text')) NOT BETWEEN 1 AND 300
             )
        ))
BEGIN
  SELECT RAISE(ABORT, 'decision_log questions must be a bounded question set with one chosen and one recommended letter');
END;

CREATE UNIQUE INDEX decision_log_comment ON decision_log (project_slug, comment_id) WHERE comment_id IS NOT NULL;
-- First decision per revision (#1402 control 3), both modes.
CREATE UNIQUE INDEX decision_log_revision ON decision_log (project_slug, item_number, revision) WHERE revision IS NOT NULL;
CREATE INDEX decision_log_recent ON decision_log (account_id, decided_at DESC, id DESC);
CREATE INDEX decision_log_project ON decision_log (project_slug, decided_at DESC, id DESC);
CREATE INDEX decision_log_epic_backfill ON decision_log (source, id) WHERE epic_checked_at IS NULL;

-- Append-only. The one exception is the epic, set once from NULL (the `asks_answered_once` pattern). Deleting an
-- account later needs a migration that drops these triggers first.
CREATE TRIGGER decision_log_append_only_update BEFORE UPDATE OF
  id, account_id, project_slug, source, owner_decision_id, comment_id, comment_url, item_number, item_key,
  item_title, item_url, form, command, owner_said, text, text_truncated, questions, revision, categories, kind,
  decided_by_kind, decided_by, decided_by_user_id, decided_at, via, channel, search_text, recorded_at
ON decision_log
BEGIN
  SELECT RAISE(ABORT, 'decision_log is append-only');
END;
CREATE TRIGGER decision_log_epic_once BEFORE UPDATE OF epic_number, epic_checked_at ON decision_log
WHEN OLD.epic_checked_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'decision_log is append-only');
END;
CREATE TRIGGER decision_log_never_deleted BEFORE DELETE ON decision_log
BEGIN
  SELECT RAISE(ABORT, 'decision_log is never deleted (#1327: no retention on any plan)');
END;

-- Full-text index. External content: the index only, `search_text` stays in decision_log. Filled on insert; the table
-- is append-only, so there is nothing to update or delete in it.
CREATE VIRTUAL TABLE decision_log_fts USING fts5(
  search_text, content='decision_log', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER decision_log_fts_insert AFTER INSERT ON decision_log
BEGIN
  INSERT INTO decision_log_fts (rowid, search_text) VALUES (NEW.id, NEW.search_text);
END;

-- «Заменено»: a link between two decisions of one account, never an edit of either.
CREATE TABLE decision_log_links (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts (id),
  decision_id     INTEGER NOT NULL REFERENCES decision_log (id),
  superseded_by   INTEGER NOT NULL REFERENCES decision_log (id),
  reason          TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  linked_by       TEXT NOT NULL REFERENCES users (id),
  linked_at       TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  CHECK (decision_id <> superseded_by)
);
CREATE UNIQUE INDEX decision_log_links_once ON decision_log_links (decision_id, superseded_by);
CREATE INDEX decision_log_links_newer ON decision_log_links (superseded_by);
-- Same account, and the replacement decided no earlier than what it replaces.
CREATE TRIGGER decision_log_links_same_account BEFORE INSERT ON decision_log_links
WHEN NOT EXISTS (
  SELECT 1 FROM decision_log a JOIN decision_log b ON b.id = NEW.superseded_by
  WHERE a.id = NEW.decision_id AND a.account_id = NEW.account_id AND b.account_id = NEW.account_id
    AND b.decided_at >= a.decided_at
)
BEGIN
  SELECT RAISE(ABORT, 'decision_log_links must join two decisions of one account, the later replacing the earlier');
END;
CREATE TRIGGER decision_log_links_append_only_update BEFORE UPDATE ON decision_log_links
BEGIN
  SELECT RAISE(ABORT, 'decision_log_links is append-only');
END;
CREATE TRIGGER decision_log_links_append_only_delete BEFORE DELETE ON decision_log_links
BEGIN
  SELECT RAISE(ABORT, 'decision_log_links is never deleted (#1327: no retention on any plan)');
END;

-- Import runs (ADR 0006 data model, created here; #437 adds kind 'tracker'). Not append-only: a run's cursor and
-- counts move with every page.
CREATE TABLE imports (
  id           INTEGER PRIMARY KEY,
  project_slug TEXT NOT NULL REFERENCES projects (slug),
  source       TEXT NOT NULL CHECK (source IN ('github')),
  kind         TEXT NOT NULL CHECK (kind IN ('decisions')),
  state        TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
  requested_by TEXT NOT NULL REFERENCES users (id),
  started_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  finished_at  TEXT,
  -- The GitHub `since` lower bound.
  since        TEXT,
  cursor       TEXT CHECK (cursor IS NULL OR (json_valid(cursor) AND length(cursor) <= 1024)),
  stats        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(stats) AND length(stats) <= 4096),
  -- A code, never a message.
  error        TEXT CHECK (error IS NULL OR length(error) <= 64)
);
CREATE UNIQUE INDEX imports_active ON imports (project_slug, kind) WHERE state IN ('queued', 'running');
