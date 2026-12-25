-- Push tokens for `task` jobs (#1371 token slice 1, ADR 0008 "Amendment (#1371)"). The runner that holds a live `task`
-- job may ask the console for a short-lived GitHub token that can push one branch of the project's repository. Nothing
-- of the request chooses the repository, the branch or the expected remote state: they come from the rows below. The
-- route is switched off by `ALLOW_JOB_PUSH_TOKENS` and by the operator's stop `job-push-token`.
--
-- No token, token hash or part of a token is stored anywhere: a row records that a token was asked for, whether one
-- was handed out, until when it lives, and what its runner reported it did.

-- The operator's stops (0040) gain `job-push-token`. The CHECK list is closed, so the table is rebuilt by copy; no
-- table references it and no Worker code writes it.
CREATE TABLE operator_stops_0076 (
  name       TEXT PRIMARY KEY NOT NULL CHECK (name IN ('actions-setup-write', 'job-push-token')),
  stopped_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', stopped_at) IS substr(stopped_at, 1, 19) AND substr(stopped_at, -1) = 'Z'
  ),
  -- Why, for whoever lifts it later: an incident or issue reference. Never a secret.
  reason     TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200)
);
INSERT INTO operator_stops_0076 (name, stopped_at, reason) SELECT name, stopped_at, reason FROM operator_stops;
DROP TABLE operator_stops;
ALTER TABLE operator_stops_0076 RENAME TO operator_stops;

-- The branch a job pushes, decided by the console once per job and kept: every retry of the route answers the same
-- branch. `kind` is `new` (a branch that must not exist yet); a rework branch needs the console's own record of the pull
-- request it opened for the item, which does not exist yet, so no other kind is admitted. The prefix follows the base
-- by the project's gitflow: `feature/` from `dev`, `fix/` from `stage`, `hotfix/` from `main`.
CREATE TABLE job_push_branches (
  job_id       TEXT PRIMARY KEY NOT NULL REFERENCES jobs (id),
  account_id   TEXT NOT NULL REFERENCES accounts (id),
  project_slug TEXT NOT NULL REFERENCES projects (slug),
  repo_id      INTEGER NOT NULL CHECK (repo_id > 0),
  item_number  INTEGER NOT NULL CHECK (item_number >= 1),
  kind         TEXT NOT NULL CHECK (kind IN ('new')),
  base         TEXT NOT NULL CHECK (base IN ('dev', 'stage', 'main')),
  branch       TEXT NOT NULL CHECK (
    length(branch) BETWEEN 3 AND 200
    AND branch NOT GLOB '*[^a-z0-9/._-]*'
    AND branch NOT GLOB 'chore/product-team-*'
    AND (
      (base = 'dev' AND branch GLOB 'feature/[1-9]*')
      OR (base = 'stage' AND branch GLOB 'fix/[1-9]*')
      OR (base = 'main' AND branch GLOB 'hotfix/[1-9]*')
    )
  ),
  created_at   TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  )
);
-- One job per branch of a repository.
CREATE UNIQUE INDEX job_push_branches_repo_branch ON job_push_branches (repo_id, branch);

CREATE TRIGGER job_push_branches_of_task_job
BEFORE INSERT ON job_push_branches
WHEN NOT EXISTS (
  SELECT 1 FROM jobs
  WHERE id = NEW.job_id AND kind = 'task' AND account_id = NEW.account_id AND project_slug = NEW.project_slug
)
BEGIN
  SELECT RAISE(ABORT, 'a push branch belongs to a task job of its project and account');
END;

CREATE TRIGGER job_push_branches_kept
BEFORE UPDATE ON job_push_branches
BEGIN
  SELECT RAISE(ABORT, 'a job push branch never changes');
END;

CREATE TRIGGER job_push_branches_never_deleted
BEFORE DELETE ON job_push_branches
BEGIN
  SELECT RAISE(ABORT, 'a job push branch is never deleted');
END;

-- One row per token asked for. `status`: `pending` while the console asks GitHub (`expires_at` is then the deadline of
-- that request), `issued` once the token was handed to the runner (`expires_at` is GitHub's expiry), `withheld` when no
-- token reached the runner (`failure` says why; the row is settled at once). A token is live while its row is not
-- settled and `expires_at` lies ahead. The settle is the runner's report: `pushed` with the commit it pushed, `refused`
-- or `unused`, and whether it revoked the token. A `pushed` row is the record "job X pushed sha S to branch B of
-- repository R" that later slices read.
CREATE TABLE job_push_tokens (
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
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('pushed', 'refused', 'unused')),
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
  CHECK ((settled_at IS NOT NULL) = (status = 'withheld' OR outcome IS NOT NULL))
);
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
