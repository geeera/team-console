-- A push token can be settled as `unknown` (#1371 token slice 2): the console handed the token out, but its runner does
-- not hold it (the answer was lost, or the runner restarted), so nobody can say whether it was used. The console treats
-- such a row as possibly used. The CHECK list is closed, so the table is rebuilt by copy, with its index and guards as
-- 0076 made them; no table references it. Runners that only send the three older outcomes keep working.
CREATE TABLE job_push_tokens_0079 (
  id              TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  job_id          TEXT NOT NULL REFERENCES job_push_branches (job_id),
  account_id      TEXT NOT NULL REFERENCES accounts (id),
  runner_id       TEXT NOT NULL REFERENCES runners (id),
  installation_id INTEGER NOT NULL CHECK (installation_id > 0),
  repo_id         INTEGER NOT NULL CHECK (repo_id > 0),
  branch          TEXT NOT NULL CHECK (length(branch) BETWEEN 3 AND 200),
  -- `absent`: the branch must not exist on the remote; else the 40-hex commit the remote branch must point at.
  expected_head   TEXT NOT NULL CHECK (
    expected_head = 'absent' OR (length(expected_head) = 40 AND expected_head NOT GLOB '*[^0-9a-f]*')
  ),
  requested_at    TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', requested_at) IS substr(requested_at, 1, 19) AND substr(requested_at, -1) = 'Z'
  ),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'withheld')),
  expires_at      TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', expires_at) IS substr(expires_at, 1, 19) AND substr(expires_at, -1) = 'Z'
  ),
  failure         TEXT CHECK (
    failure IS NULL OR failure IN (
      'write-disabled', 'permission-missing', 'installation-missing', 'scope-mismatch', 'github-auth',
      'github-unavailable', 'github-error', 'internal', 'job-ended', 'stopped', 'account-stopped'
    )
  ),
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('pushed', 'refused', 'unused', 'unknown')),
  pushed_sha      TEXT CHECK (pushed_sha IS NULL OR (length(pushed_sha) = 40 AND pushed_sha NOT GLOB '*[^0-9a-f]*')),
  revoked         INTEGER CHECK (revoked IS NULL OR revoked IN (0, 1)),
  settled_at      TEXT CHECK (
    settled_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', settled_at) IS substr(settled_at, 1, 19) AND substr(settled_at, -1) = 'Z')
  ),
  CHECK ((status = 'withheld') = (failure IS NOT NULL)),
  CHECK (outcome IS NULL OR status = 'issued'),
  CHECK ((outcome IS 'pushed') = (pushed_sha IS NOT NULL)),
  CHECK ((outcome IS NULL) = (revoked IS NULL)),
  -- A runner that never held the token cannot have revoked it.
  CHECK (outcome IS NOT 'unknown' OR revoked = 0),
  CHECK ((settled_at IS NOT NULL) = (status = 'withheld' OR outcome IS NOT NULL))
);
INSERT INTO job_push_tokens_0079 (
  id, job_id, account_id, runner_id, installation_id, repo_id, branch, expected_head, requested_at, status, expires_at,
  failure, outcome, pushed_sha, revoked, settled_at
)
SELECT
  id, job_id, account_id, runner_id, installation_id, repo_id, branch, expected_head, requested_at, status, expires_at,
  failure, outcome, pushed_sha, revoked, settled_at
FROM job_push_tokens;
DROP TABLE job_push_tokens;
ALTER TABLE job_push_tokens_0079 RENAME TO job_push_tokens;

-- The one-live-token and hourly terms of the insert, and the settle's lookup.
CREATE INDEX job_push_tokens_job ON job_push_tokens (job_id, requested_at);

CREATE TRIGGER job_push_tokens_of_branch
BEFORE INSERT ON job_push_tokens
WHEN NOT EXISTS (
  SELECT 1 FROM job_push_branches b
  WHERE b.job_id = NEW.job_id AND b.account_id = NEW.account_id AND b.repo_id = NEW.repo_id AND b.branch = NEW.branch
)
BEGIN
  SELECT RAISE(ABORT, 'a push token is for the stored branch of its job');
END;

CREATE TRIGGER job_push_tokens_inserted_pending
BEFORE INSERT ON job_push_tokens
WHEN NEW.status IS NOT 'pending' OR NEW.outcome IS NOT NULL OR NEW.settled_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a push token row starts pending');
END;

-- Identity and request columns never change; `pending` moves once to `issued` or `withheld`, an `issued` row may move
-- to `withheld` (the job ended before it was handed out) or take one report, and a settled row never changes.
CREATE TRIGGER job_push_tokens_transitions
BEFORE UPDATE ON job_push_tokens
WHEN NEW.id IS NOT OLD.id OR NEW.job_id IS NOT OLD.job_id OR NEW.account_id IS NOT OLD.account_id
  OR NEW.runner_id IS NOT OLD.runner_id OR NEW.installation_id IS NOT OLD.installation_id
  OR NEW.repo_id IS NOT OLD.repo_id OR NEW.branch IS NOT OLD.branch OR NEW.expected_head IS NOT OLD.expected_head
  OR NEW.requested_at IS NOT OLD.requested_at
  OR OLD.settled_at IS NOT NULL
  OR (OLD.status = 'pending' AND NEW.status NOT IN ('issued', 'withheld'))
  OR (OLD.status = 'pending' AND NEW.outcome IS NOT NULL)
  OR (OLD.status = 'issued' AND NEW.status = 'issued' AND NEW.expires_at IS NOT OLD.expires_at)
  OR (OLD.status = 'issued' AND NEW.status = 'withheld' AND NEW.outcome IS NOT NULL)
  OR (OLD.status = 'issued' AND NEW.status NOT IN ('issued', 'withheld'))
BEGIN
  SELECT RAISE(ABORT, 'a push token row only moves forward');
END;

CREATE TRIGGER job_push_tokens_never_deleted
BEFORE DELETE ON job_push_tokens
BEGIN
  SELECT RAISE(ABORT, 'a push token row is never deleted');
END;
