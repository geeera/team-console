-- A verdict names the base branch it was given for, and a review job gives one verdict (#1567).

-- The base the console gave the review job, copied from the job's payload. NULL only on rows written before this
-- migration, and by a Worker older than it: such a row matches no pull request, so the gate never counts it.
ALTER TABLE verdicts ADD COLUMN base_ref TEXT CHECK (base_ref IS NULL OR length(base_ref) BETWEEN 1 AND 255);

-- The guard's lookup and the resend's. Not UNIQUE: rows written before may name one job twice, and stay as they are.
CREATE INDEX verdicts_job ON verdicts (job_id);

CREATE TRIGGER verdicts_once_per_job
BEFORE INSERT ON verdicts
WHEN EXISTS (SELECT 1 FROM verdicts WHERE job_id = NEW.job_id)
BEGIN
  SELECT RAISE(ABORT, 'a review job gives one verdict');
END;
