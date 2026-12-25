-- A job's estimated share of its runner's weekly Claude limit (#1562): how far `seven_day` utilization rose while the job
-- ran, split among the jobs running at the time. Kept on the job because the readings behind it (0066) are deleted after
-- 8 days. A fraction, written once by `JobsRepo.finish`. NULL is unknown, never zero: the job ran before this column, its
-- runner reported no reading, or the week reset meanwhile.
ALTER TABLE jobs ADD COLUMN limit_share REAL CHECK (limit_share IS NULL OR (limit_share >= 0 AND limit_share <= 10));
-- The runner's jobs that overlapped the finishing one, without a walk over its whole history.
CREATE INDEX jobs_runner_finished ON jobs (runner_id, finished_at);
