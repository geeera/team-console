-- Console run hardening (#1131).
--
-- 1. The jobs of a run are found by `json_extract(payload, '$.run')`: the run-wide children cap (#1127) counts a run's
--    `task` children inside every children insert, and Stop, the wake and the run view list the run's jobs. Without an
--    index each of those scans the project's jobs; with it the planner seeks the run. The expression must stay exactly
--    `json_extract(payload, '$.run')` in those queries for SQLite to match it.
CREATE INDEX jobs_project_payload_run ON jobs (project_slug, json_extract(payload, '$.run'));

-- 2. When the owner last commented on GitHub on the project (#1128, #1131), as the hooks Worker received it. A comment
--    while a step runs wakes nothing (the step is live); when that step then finishes waiting for the owner, the wake
--    counts this as an answer given since the step was claimed, as it counts the console's own answers.
ALTER TABLE team_state ADD COLUMN owner_commented_at TEXT CHECK (
  owner_commented_at IS NULL
  OR (
    strftime('%Y-%m-%dT%H:%M:%S', owner_commented_at) IS substr(owner_commented_at, 1, 19)
    AND substr(owner_commented_at, -1) = 'Z'
  )
);
