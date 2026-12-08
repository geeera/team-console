-- Design revisions (#780 S6, #1171; addendum §4): the owner's edits of a live design round — ops on node ids and
-- comments — stored for the project's `ui-designer` job, which applies them in its design PR and answers with a
-- commit or a question. `DesignRevisionsRepo` is the only writer. A row is append-only but for its one way out of
-- `open` (applied, question or withdrawn, with that outcome) and the request comment set once after it is posted.
-- The owner's text (ops, comments, note) passed the secret check before the INSERT; audit rows carry ids only.

CREATE TABLE design_revisions (
  id                 TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id         TEXT NOT NULL REFERENCES accounts (id),
  project_slug       TEXT NOT NULL REFERENCES projects (slug),
  issue              INTEGER NOT NULL CHECK (issue BETWEEN 1 AND 999999999),
  round              TEXT NOT NULL CHECK (
    length(round) BETWEEN 2 AND 4 AND round GLOB 'v[1-9]*' AND substr(round, 2) NOT GLOB '*[^0-9]*'
  ),
  base_sha           TEXT NOT NULL CHECK (length(base_sha) IN (40, 64) AND base_sha NOT GLOB '*[^0-9a-f]*'),
  -- `@shared/contracts` `DesignOp[]` and `DesignRevisionComment[]`, checked by the route before the INSERT.
  ops                TEXT NOT NULL CHECK (
    json_valid(ops) AND json_type(ops) = 'array' AND length(CAST(ops AS BLOB)) <= 65536
  ),
  comments           TEXT NOT NULL CHECK (
    json_valid(comments) AND json_type(comments) = 'array' AND length(CAST(comments AS BLOB)) <= 65536
  ),
  note               TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 1000),
  -- The ops and comments in English words, one string per line, as the agent reads them (derived at the INSERT).
  words              TEXT NOT NULL CHECK (
    json_valid(words) AND json_type(words) = 'array' AND length(CAST(words AS BLOB)) <= 196608
  ),
  state              TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'applied', 'question', 'withdrawn')),
  outcome_commit     TEXT CHECK (
    outcome_commit IS NULL OR (length(outcome_commit) IN (40, 64) AND outcome_commit NOT GLOB '*[^0-9a-f]*')
  ),
  outcome_text       TEXT CHECK (outcome_text IS NULL OR length(outcome_text) BETWEEN 1 AND 2000),
  -- The `ui-designer` job that answered (applied or question).
  outcome_job_id     TEXT REFERENCES jobs (id),
  -- The request comment on the issue that asked the designer, once GitHub has it.
  request_comment_id INTEGER CHECK (request_comment_id IS NULL OR request_comment_id >= 1),
  request_url        TEXT CHECK (request_url IS NULL OR (length(request_url) <= 512 AND request_url GLOB 'https://*')),
  -- The user id of the owner who saved it.
  created_by         TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at         TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  closed_at          TEXT CHECK (
    closed_at IS NULL OR (
      strftime('%Y-%m-%dT%H:%M:%S', closed_at) IS substr(closed_at, 1, 19) AND substr(closed_at, -1) = 'Z'
    )
  ),
  -- Each state carries exactly its own outcome.
  CHECK (
    (state = 'open' AND outcome_commit IS NULL AND outcome_text IS NULL AND outcome_job_id IS NULL
      AND closed_at IS NULL)
    OR (state = 'applied' AND outcome_commit IS NOT NULL AND outcome_text IS NULL AND outcome_job_id IS NOT NULL
      AND closed_at IS NOT NULL)
    OR (state = 'question' AND outcome_commit IS NULL AND outcome_text IS NOT NULL AND outcome_job_id IS NOT NULL
      AND closed_at IS NOT NULL)
    OR (state = 'withdrawn' AND outcome_commit IS NULL AND outcome_text IS NULL AND outcome_job_id IS NULL
      AND closed_at IS NOT NULL)
  ),
  CHECK ((request_comment_id IS NULL) = (request_url IS NULL))
);

-- The canvas and the job read an issue's revisions newest first.
CREATE INDEX design_revisions_issue ON design_revisions (project_slug, issue, created_at DESC, id DESC);
-- One open revision per issue (addendum §6 L6: the frame is read-only until the agent answers or it is withdrawn).
CREATE UNIQUE INDEX design_revisions_one_open ON design_revisions (project_slug, issue) WHERE state = 'open';

-- A new row is open, unanswered and not yet requested. `INSERT OR REPLACE` would delete the row it conflicts with
-- (by id or by the one-open index) without the delete trigger, so both conflicts are refused here first.
CREATE TRIGGER design_revisions_insert_open
BEFORE INSERT ON design_revisions
WHEN NEW.state IS NOT 'open' OR NEW.request_comment_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM design_revisions WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'design revisions are append-only');
END;
CREATE TRIGGER design_revisions_one_open_kept
BEFORE INSERT ON design_revisions
WHEN EXISTS (
  SELECT 1 FROM design_revisions WHERE project_slug = NEW.project_slug AND issue = NEW.issue AND state = 'open'
)
BEGIN
  SELECT RAISE(ABORT, 'a design revision is open for this issue');
END;

-- What the owner sent never changes.
CREATE TRIGGER design_revisions_content_kept
BEFORE UPDATE ON design_revisions
WHEN NEW.id IS NOT OLD.id OR NEW.account_id IS NOT OLD.account_id OR NEW.project_slug IS NOT OLD.project_slug
  OR NEW.issue IS NOT OLD.issue OR NEW.round IS NOT OLD.round OR NEW.base_sha IS NOT OLD.base_sha
  OR NEW.ops IS NOT OLD.ops OR NEW.comments IS NOT OLD.comments OR NEW.note IS NOT OLD.note
  OR NEW.words IS NOT OLD.words OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'design revisions are append-only');
END;

-- A closed revision is final: no state, outcome or time changes once it left `open`.
CREATE TRIGGER design_revisions_closed_kept
BEFORE UPDATE OF state, outcome_commit, outcome_text, outcome_job_id, closed_at ON design_revisions
WHEN OLD.state IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'a closed design revision is final');
END;

-- The request comment is recorded once.
CREATE TRIGGER design_revisions_request_once
BEFORE UPDATE OF request_comment_id, request_url ON design_revisions
WHEN OLD.request_comment_id IS NOT NULL
  AND (NEW.request_comment_id IS NOT OLD.request_comment_id OR NEW.request_url IS NOT OLD.request_url)
BEGIN
  SELECT RAISE(ABORT, 'a design revision request is recorded once');
END;

CREATE TRIGGER design_revisions_never_deleted
BEFORE DELETE ON design_revisions
BEGIN
  SELECT RAISE(ABORT, 'design revisions are append-only');
END;
