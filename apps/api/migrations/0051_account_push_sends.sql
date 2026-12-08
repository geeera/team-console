-- The spam cap of account notice pushes (#793 slice 3, security pass "Abuse and spam limits", decision 6a): at most
-- `ACCOUNT_NOTICE_PUSH_PER_HOUR` pushes per account per hour; a notice past the cap is still stored and shown in the
-- console, and the overflow is pushed later as one digest. One counter row per account, claimed in one statement
-- (the `push_test_sends` pattern), so two notices written at once never both slip under the cap.
--
-- `window_start` is the epoch millisecond of the window's first push; the window is closed once it is an hour old.
-- `attempts` counts the pushes asked for in the window — those past the cap are its overflow. A claim that opens a
-- new window moves the closed window's overflow into `pending`; the Cron sweep folds `pending` and the overflow of a
-- closed idle window into one digest and clears both. The push itself is never on a request's critical path.
CREATE TABLE account_push_sends (
  account_id   TEXT PRIMARY KEY NOT NULL REFERENCES accounts (id),
  window_start INTEGER NOT NULL CHECK (window_start >= 0),
  attempts     INTEGER NOT NULL CHECK (attempts >= 0),
  pending      INTEGER NOT NULL DEFAULT 0 CHECK (pending >= 0)
);
-- The sweep's scan: windows that have closed with overflow, or a parked overflow.
CREATE INDEX account_push_sends_window ON account_push_sends (window_start);

-- The counter goes with its account (0047's pattern: a trigger, not `ON DELETE CASCADE`).
CREATE TRIGGER accounts_delete_account_push_sends
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM account_push_sends WHERE account_id = OLD.id;
END;

-- "Send a test" was one lock for the whole environment (0009, `id = 1`); with devices per user (0050) two owners who
-- test within 30 s of each other shared the 429 (developer note on #1087). One lock per user: `owner_key` is the
-- user's id, or the fixed key of the environment's owner before the link. Nothing but the last 30 s of state is lost.
DROP TABLE push_test_sends;
CREATE TABLE push_test_sends (
  owner_key TEXT PRIMARY KEY NOT NULL CHECK (length(owner_key) BETWEEN 1 AND 64),
  sent_at   INTEGER NOT NULL  -- epoch milliseconds
);
