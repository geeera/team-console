-- Runner watch state of a live job (#1320 S1, #1336).
--
-- The runner reports how full its session's context is, and the sessions and restarts the job has had, on every
-- heartbeat and at each watch transition (`JobWatchDto` of `@shared/contracts`). One small JSON object per job, numbers
-- and enums only, written by `JobsRepo.heartbeat` alone (the runner JWT of the holding runner) and read by the job DTO.
-- It is live state, not identity, so `jobs_identity_kept` does not list it; it lives and dies with the job row.
ALTER TABLE jobs ADD COLUMN watch TEXT CHECK (
  watch IS NULL
  OR (json_valid(watch) AND json_type(watch) = 'object' AND length(CAST(watch AS BLOB)) <= 1024)
);
