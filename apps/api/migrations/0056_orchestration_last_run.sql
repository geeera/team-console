-- How a project's last console run ended (#1036, #633 slice 3, gap G3 of its UX spec): the «Прошлый прогон» card needs
-- the run, why it ended, when and after how many steps once the lock is cleared. `OrchestrationRepo.endStatements` —
-- every end of a run (done, the step cap, a hard or a graceful Stop) — writes all four in the statement that clears
-- the lock, so they never disagree with it; the next end replaces them. The audit row stays the compliance record, not
-- a read model. Runs that ended before this migration have no record: the card appears after the next end.
ALTER TABLE team_state ADD COLUMN orchestrate_last_run_id TEXT CHECK (
  orchestrate_last_run_id IS NULL
  OR (length(orchestrate_last_run_id) = 26 AND orchestrate_last_run_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*')
);
ALTER TABLE team_state ADD COLUMN orchestrate_last_reason TEXT CHECK (
  orchestrate_last_reason IS NULL OR orchestrate_last_reason IN ('done', 'cap', 'stopped')
);
ALTER TABLE team_state ADD COLUMN orchestrate_last_ended_at TEXT CHECK (
  orchestrate_last_ended_at IS NULL
  OR (
    strftime('%Y-%m-%dT%H:%M:%S', orchestrate_last_ended_at) IS substr(orchestrate_last_ended_at, 1, 19)
    AND substr(orchestrate_last_ended_at, -1) = 'Z'
  )
);
ALTER TABLE team_state ADD COLUMN orchestrate_last_steps INTEGER CHECK (
  orchestrate_last_steps IS NULL OR orchestrate_last_steps >= 0
);
