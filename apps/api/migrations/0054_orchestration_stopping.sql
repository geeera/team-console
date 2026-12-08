-- Graceful stop of a console run (#1035, #633 slice 2, ADR 0010 amendment; owner decision 2026-11-30): «finish the
-- current job, start nothing new». Set while the run's lock still holds and its running jobs finish; the wake then
-- enqueues no step and ends the run once nothing of it is live. Cleared with the lock by every end of the run
-- (`OrchestrationRepo.endStatements`), so it never outlives the run it stops. A UTC `toISOString` timestamp, like
-- every time the Worker compares.
ALTER TABLE team_state ADD COLUMN orchestrate_stopping_at TEXT CHECK (
  orchestrate_stopping_at IS NULL
  OR (
    strftime('%Y-%m-%dT%H:%M:%S', orchestrate_stopping_at) IS substr(orchestrate_stopping_at, 1, 19)
    AND substr(orchestrate_stopping_at, -1) = 'Z'
  )
);
