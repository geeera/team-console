-- "Stop everything" (#1559, docs/security/1559-stop-everything.md). One row per stop of an account; the open one
-- (`resumed_at IS NULL`) keeps every job of the account from being handed out (`accountNotStoppedSql`). Written only by
-- `AccountStopsRepo`. `stopped_by` and `resumed_by` are the audit actor: a user id, or the sign-in door without one.
CREATE TABLE account_stops (
  id         TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id TEXT NOT NULL REFERENCES accounts (id),
  stopped_at TEXT NOT NULL,
  stopped_by TEXT NOT NULL CHECK (length(stopped_by) BETWEEN 1 AND 255),
  resumed_at TEXT,
  resumed_by TEXT CHECK (resumed_by IS NULL OR length(resumed_by) BETWEEN 1 AND 255),
  CHECK ((resumed_at IS NULL) = (resumed_by IS NULL))
);
CREATE UNIQUE INDEX account_stops_open ON account_stops (account_id) WHERE resumed_at IS NULL;

-- A stop keeps who and when, and a closed one never opens again: the next stop is a new row.
CREATE TRIGGER account_stops_kept
BEFORE UPDATE ON account_stops
WHEN OLD.resumed_at IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.account_id IS NOT OLD.account_id
  OR NEW.stopped_at IS NOT OLD.stopped_at OR NEW.stopped_by IS NOT OLD.stopped_by
BEGIN
  SELECT RAISE(ABORT, 'a stop is only ever closed, once');
END;

-- Which stop cancelled the job, and when its own runner reported the end of it. NULL: no stop, or no report yet.
ALTER TABLE jobs ADD COLUMN stop_id TEXT REFERENCES account_stops (id);
ALTER TABLE jobs ADD COLUMN stop_confirmed_at TEXT CHECK (stop_confirmed_at IS NULL OR stop_id IS NOT NULL);
CREATE INDEX jobs_stop ON jobs (stop_id) WHERE stop_id IS NOT NULL;
