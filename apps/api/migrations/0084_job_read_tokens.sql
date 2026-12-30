-- Read tokens for a runner's git (#1695, ADR 0008 "Amendment (#1695)"). The runner that holds a live job may ask the
-- console for a short-lived GitHub token that reads the project's one repository. Nothing of the request chooses the
-- repository. The route is switched off by `ALLOW_JOB_READ_TOKENS` and by the operator's stop `job-read-token`.
--
-- No token, token hash or part of a token is stored anywhere: a row records that a token was asked for, whether one
-- was handed out, until when it lives, and what its runner reported.

-- The operator's stops (0040, 0076) gain `job-read-token`. The CHECK list is closed, so the table is rebuilt by copy;
-- no table references it and no Worker code writes it.
CREATE TABLE operator_stops_0084 (
  name       TEXT PRIMARY KEY NOT NULL CHECK (name IN ('actions-setup-write', 'job-push-token', 'job-read-token')),
  stopped_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', stopped_at) IS substr(stopped_at, 1, 19) AND substr(stopped_at, -1) = 'Z'
  ),
  -- Why, for whoever lifts it later: an incident or issue reference. Never a secret.
  reason     TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200)
);
INSERT INTO operator_stops_0084 (name, stopped_at, reason) SELECT name, stopped_at, reason FROM operator_stops;
DROP TABLE operator_stops;
ALTER TABLE operator_stops_0084 RENAME TO operator_stops;

-- One row per token asked for, with the states of `job_push_tokens` (0076): `pending` while the console asks GitHub
-- (`expires_at` is then the deadline of that request), `issued` once handed to the runner (`expires_at` is GitHub's),
-- `withheld` when no token reached the runner. `attempt` is the job's attempt that asked: one used token each.
CREATE TABLE job_read_tokens (
  id              TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  job_id          TEXT NOT NULL REFERENCES jobs (id),
  attempt         INTEGER NOT NULL CHECK (attempt >= 1),
  account_id      TEXT NOT NULL REFERENCES accounts (id),
  runner_id       TEXT NOT NULL REFERENCES runners (id),
  installation_id INTEGER NOT NULL CHECK (installation_id > 0),
  repo_id         INTEGER NOT NULL CHECK (repo_id > 0),
  requested_at    TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', requested_at) IS substr(requested_at, 1, 19) AND substr(requested_at, -1) = 'Z'
  ),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'withheld')),
  expires_at      TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', expires_at) IS substr(expires_at, 1, 19) AND substr(expires_at, -1) = 'Z'
  ),
  failure         TEXT CHECK (
    failure IS NULL OR failure IN (
      'switched-off', 'permission-missing', 'installation-missing', 'scope-mismatch', 'github-auth',
      'github-unavailable', 'github-error', 'internal', 'job-ended', 'repository-changed', 'stopped', 'account-stopped'
    )
  ),
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('fetched', 'failed', 'unused', 'unknown')),
  revoked         INTEGER CHECK (revoked IS NULL OR revoked IN (0, 1)),
  settled_at      TEXT CHECK (
    settled_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', settled_at) IS substr(settled_at, 1, 19) AND substr(settled_at, -1) = 'Z')
  ),
  CHECK ((status = 'withheld') = (failure IS NOT NULL)),
  CHECK (outcome IS NULL OR status = 'issued'),
  CHECK ((outcome IS NULL) = (revoked IS NULL)),
  -- A runner that never held the token cannot have revoked it.
  CHECK (outcome IS NOT 'unknown' OR revoked = 0),
  CHECK ((settled_at IS NOT NULL) = (status = 'withheld' OR outcome IS NOT NULL))
);
-- The one-live-token, per-attempt and hourly terms of the insert.
CREATE INDEX job_read_tokens_job ON job_read_tokens (job_id, requested_at);

CREATE TRIGGER job_read_tokens_of_job
BEFORE INSERT ON job_read_tokens
WHEN NOT EXISTS (
  SELECT 1 FROM jobs j JOIN projects p ON p.slug = j.project_slug
  WHERE j.id = NEW.job_id AND j.account_id = NEW.account_id AND j.runner_id = NEW.runner_id
    AND j.attempt = NEW.attempt AND p.repo_id = NEW.repo_id
)
BEGIN
  SELECT RAISE(ABORT, 'a read token is for the repository of its job''s project');
END;

CREATE TRIGGER job_read_tokens_inserted_pending
BEFORE INSERT ON job_read_tokens
WHEN NEW.status IS NOT 'pending' OR NEW.outcome IS NOT NULL OR NEW.settled_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a read token row starts pending');
END;

-- Identity and request columns never change; `pending` moves once to `issued` or `withheld`, an `issued` row may move
-- to `withheld` (it was never handed out) or take one report, and a settled row never changes.
CREATE TRIGGER job_read_tokens_transitions
BEFORE UPDATE ON job_read_tokens
WHEN NEW.id IS NOT OLD.id OR NEW.job_id IS NOT OLD.job_id OR NEW.attempt IS NOT OLD.attempt
  OR NEW.account_id IS NOT OLD.account_id OR NEW.runner_id IS NOT OLD.runner_id
  OR NEW.installation_id IS NOT OLD.installation_id OR NEW.repo_id IS NOT OLD.repo_id
  OR NEW.requested_at IS NOT OLD.requested_at
  OR OLD.settled_at IS NOT NULL
  OR (OLD.status = 'pending' AND NEW.status NOT IN ('issued', 'withheld'))
  OR (OLD.status = 'pending' AND NEW.outcome IS NOT NULL)
  OR (OLD.status = 'issued' AND NEW.status = 'issued' AND NEW.expires_at IS NOT OLD.expires_at)
  OR (OLD.status = 'issued' AND NEW.status = 'withheld' AND NEW.outcome IS NOT NULL)
  OR (OLD.status = 'issued' AND NEW.status NOT IN ('issued', 'withheld'))
BEGIN
  SELECT RAISE(ABORT, 'a read token row only moves forward');
END;

CREATE TRIGGER job_read_tokens_never_deleted
BEFORE DELETE ON job_read_tokens
BEGIN
  SELECT RAISE(ABORT, 'a read token row is never deleted');
END;
