-- Per-runner Claude usage-window readings (#1326 S1, ADR 0008 "Amendment (#1326)"): numbers and enums the runner read
-- from the CLI's `rate_limit_event`, written by `RunnerLimitsRepo.record` alone (the runner JWT of the holding runner, on
-- the job heartbeat). The only subscription telemetry the console holds: never a credential, header, prompt or output.
-- 8 days of retention for the 7-day trend (`sweepLimitReadings`); an unchanged reading within 5 minutes writes no row.

CREATE TABLE runner_limit_readings (
  id          INTEGER PRIMARY KEY,
  runner_id   TEXT NOT NULL REFERENCES runners (id),
  account_id  TEXT NOT NULL REFERENCES accounts (id),
  limit_window TEXT NOT NULL CHECK (limit_window IN (
    'five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_overage_included', 'overage'
  )),
  status      TEXT NOT NULL CHECK (status IN ('allowed', 'allowed_warning', 'rejected')),
  utilization REAL CHECK (utilization IS NULL OR (utilization >= 0 AND utilization <= 10)),
  -- NULL when the CLI gave none.
  resets_at   TEXT CHECK (
    resets_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', resets_at) IS substr(resets_at, 1, 19) AND substr(resets_at, -1) = 'Z')
  ),
  -- This window is the one `rate_limit_info.rateLimitType` named.
  limiting    INTEGER NOT NULL DEFAULT 0 CHECK (limiting IN (0, 1)),
  -- min(runner clock, server clock).
  observed_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', observed_at) IS substr(observed_at, 1, 19) AND substr(observed_at, -1) = 'Z'
  ),
  received_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', received_at) IS substr(received_at, 1, 19) AND substr(received_at, -1) = 'Z'
  )
);
-- The latest reading per window (the dedupe, the claim in S3) and the age sweep.
CREATE INDEX runner_limit_readings_latest ON runner_limit_readings (runner_id, limit_window, observed_at DESC);
CREATE INDEX runner_limit_readings_age ON runner_limit_readings (observed_at);

-- C9: a reading is of the runner's own account, whoever writes it.
CREATE TRIGGER runner_limit_readings_account_is_runners
BEFORE INSERT ON runner_limit_readings
WHEN NOT EXISTS (SELECT 1 FROM runners WHERE id = NEW.runner_id AND account_id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'runner_limit_readings.account_id must be the runner''s account');
END;

-- Deletion (0047's pattern: triggers, not `ON DELETE CASCADE`). A revoked runner takes its readings with it, whichever
-- statement revoked it (a withdrawn member runner leaves no usage data behind); so do a deleted runner and account (T-6).
CREATE TRIGGER runners_revoke_limit_readings
AFTER UPDATE OF revoked_at ON runners
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM runner_limit_readings WHERE runner_id = NEW.id;
END;
CREATE TRIGGER runners_delete_limit_readings
BEFORE DELETE ON runners
BEGIN
  DELETE FROM runner_limit_readings WHERE runner_id = OLD.id;
END;
CREATE TRIGGER accounts_delete_limit_readings
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM runner_limit_readings WHERE account_id = OLD.id;
END;

-- The account's usage → sessions rule (#1326 decision 3); NULL = `DEFAULT_LIMIT_POLICY`. Owner-written, audited, saved
-- compare-and-set on the revision. Settings, not identity: `accounts`' identity triggers do not list them.
ALTER TABLE accounts ADD COLUMN limit_policy TEXT CHECK (
  limit_policy IS NULL
  OR (json_valid(limit_policy) AND json_type(limit_policy) = 'object' AND length(CAST(limit_policy AS BLOB)) <= 2048)
);
ALTER TABLE accounts ADD COLUMN limit_policy_revision INTEGER NOT NULL DEFAULT 0 CHECK (limit_policy_revision >= 0);
