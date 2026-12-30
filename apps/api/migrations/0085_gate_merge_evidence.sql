-- The owner's evidence for the switch to the console gate (#1567, ADR 0006): a rehearsal on another project, then
-- merges whose verdicts the owner read in full before merging. Ids and instants only: a verdict's text stays in
-- `verdicts`. Whether a row still counts is judged when it is read (`gate-evidence.repo.ts`), never stored.

CREATE TABLE gate_rehearsals (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  project_slug   TEXT NOT NULL REFERENCES projects (slug),
  -- Where the rehearsal took place: never the project itself.
  rehearsal_slug TEXT NOT NULL REFERENCES projects (slug) CHECK (rehearsal_slug <> project_slug),
  created_at     TEXT NOT NULL CHECK (
    length(created_at) = 24 AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at
  ),
  created_by     TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255)
);
CREATE INDEX gate_rehearsals_project ON gate_rehearsals (project_slug, created_at);

CREATE TRIGGER gate_rehearsals_one_account
BEFORE INSERT ON gate_rehearsals
WHEN NOT EXISTS (
  SELECT 1 FROM projects p JOIN projects r ON r.account_id = p.account_id
  WHERE p.slug = NEW.project_slug AND r.slug = NEW.rehearsal_slug
)
BEGIN
  SELECT RAISE(ABORT, 'a rehearsal is on a project of the same account');
END;
CREATE TRIGGER gate_rehearsals_never_updated
BEFORE UPDATE ON gate_rehearsals
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;
CREATE TRIGGER gate_rehearsals_never_deleted
BEFORE DELETE ON gate_rehearsals
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;
-- `INSERT OR REPLACE` deletes the row it conflicts with without firing the delete trigger.
CREATE TRIGGER gate_rehearsals_never_replaced
BEFORE INSERT ON gate_rehearsals
WHEN EXISTS (SELECT 1 FROM gate_rehearsals WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;

CREATE TABLE gate_confirmations (
  id              TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  project_slug    TEXT NOT NULL REFERENCES projects (slug),
  pull_request_id INTEGER NOT NULL REFERENCES pull_requests (id),
  head_sha        TEXT NOT NULL CHECK (length(head_sha) = 40 AND head_sha NOT GLOB '*[^0-9a-f]*'),
  base_ref        TEXT NOT NULL CHECK (length(base_ref) BETWEEN 1 AND 255),
  -- The verdicts the owner read: the one that counted for each role the gate required.
  verdict_ids     TEXT NOT NULL CHECK (
    json_valid(verdict_ids) AND json_type(verdict_ids) = 'array' AND json_array_length(verdict_ids) BETWEEN 1 AND 3
  ),
  -- The last verdict recorded for the pull request then, on whatever head: one recorded after it makes the row not count.
  newest_verdict_id TEXT NOT NULL REFERENCES verdicts (id),
  needed_security INTEGER NOT NULL CHECK (needed_security IN (0, 1)),
  -- What the console's settings required of a pull request then, as canonical JSON; other settings make it not count.
  required_rule   TEXT NOT NULL CHECK (json_valid(required_rule) AND length(required_rule) <= 16384),
  created_at      TEXT NOT NULL CHECK (
    length(created_at) = 24 AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at
  ),
  created_by      TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255)
);
CREATE INDEX gate_confirmations_project ON gate_confirmations (project_slug, created_at);

CREATE TRIGGER gate_confirmations_of_project
BEFORE INSERT ON gate_confirmations
WHEN NOT EXISTS (
  SELECT 1 FROM pull_requests WHERE id = NEW.pull_request_id AND project_slug = NEW.project_slug
)
BEGIN
  SELECT RAISE(ABORT, 'a confirmation is for a pull request of its project');
END;
CREATE TRIGGER gate_confirmations_never_updated
BEFORE UPDATE ON gate_confirmations
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;
CREATE TRIGGER gate_confirmations_never_deleted
BEFORE DELETE ON gate_confirmations
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;
CREATE TRIGGER gate_confirmations_never_replaced
BEFORE INSERT ON gate_confirmations
WHEN EXISTS (SELECT 1 FROM gate_confirmations WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'gate evidence is append-only');
END;
