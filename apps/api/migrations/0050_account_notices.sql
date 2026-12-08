-- Per-account owner notices (#793, architect note "Data model", security pass; decisions 1a and 2a). A notice is the
-- durable record that every owner of an account must be told of something (first kind: an `all`-scope runner serving
-- a new or newly-subscription project, #775 R-SCOPE-2); push is a best-effort nudge towards it, never the record.
-- Recipients are derived, not stored: an owner of the account at read time who joined before the notice was made.
-- The per-user read state is the only thing a client ever writes. Ids are ULIDs and timestamps ISO 8601 UTC text,
-- CHECKed as 0049's.

CREATE TABLE account_notices (
  id         TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id TEXT NOT NULL REFERENCES accounts (id),
  -- A CHECK, not a lookup table: a new kind is a migration anyway, since its payload shape is CHECKed below.
  kind       TEXT NOT NULL CHECK (kind IN ('runner.scope_serving')),
  -- `created:<slug>` or `subscription:<slug>:<revision>` (architect note "Dedup"): a replay of one event is one row.
  dedupe_key TEXT NOT NULL CHECK (
    length(dedupe_key) BETWEEN 1 AND 255 AND dedupe_key GLOB '[a-z0-9]*' AND dedupe_key NOT GLOB '*[^a-z0-9:._-]*'
  ),
  -- The fixed shape of `runner.scope_serving` (`isRunnerScopeServingPayload` of @shared/contracts is the first fence):
  -- the project, what made the runners serve it, how many. No runner names or ids: those stay in the audit row.
  payload    TEXT NOT NULL CHECK (
    json_valid(payload) AND json_type(payload) = 'object' AND length(CAST(payload AS BLOB)) <= 1024
    AND json_type(payload, '$.projectSlug') = 'text'
    AND json_extract(payload, '$.trigger') IN ('created', 'subscription')
    AND json_type(payload, '$.runnerCount') = 'integer'
    AND json_extract(payload, '$.runnerCount') BETWEEN 1 AND 10000
  ),
  created_at TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  UNIQUE (account_id, dedupe_key)
);
-- The owner's list (newest first within an account) and the 90-day prune.
CREATE INDEX account_notices_account ON account_notices (account_id, created_at);

-- A notice is append-only for everyone: what happened, where and when is never rewritten (security pass "Integrity");
-- the server's prune is the only delete.
CREATE TRIGGER account_notices_identity_kept
BEFORE UPDATE ON account_notices
BEGIN
  SELECT RAISE(ABORT, 'a notice keeps its identity');
END;
-- `INSERT OR REPLACE` would rewrite a notice through its id or its dedupe key without an UPDATE trigger firing (see
-- 0018 `users_never_replaced`). This also turns `ON CONFLICT DO NOTHING` into an abort, so the writer inserts with
-- `WHERE NOT EXISTS` and reads `changes()` to learn whether the notice is new.
CREATE TRIGGER account_notices_never_replaced
BEFORE INSERT ON account_notices
WHEN EXISTS (
  SELECT 1 FROM account_notices
  WHERE id = NEW.id OR (account_id = NEW.account_id AND dedupe_key = NEW.dedupe_key)
)
BEGIN
  SELECT RAISE(ABORT, 'a notice keeps its identity');
END;

-- Who has read what. A row is written once by its user (the one client write) and only by a recipient.
CREATE TABLE account_notice_reads (
  notice_id TEXT NOT NULL REFERENCES account_notices (id),
  user_id   TEXT NOT NULL REFERENCES users (id),
  read_at   TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', read_at) IS substr(read_at, 1, 19) AND substr(read_at, -1) = 'Z'
  ),
  PRIMARY KEY (notice_id, user_id)
);
-- The recipient rule, as the schema's own fence beside the repo's: an owner of the notice's account who joined
-- before the notice. `account_members.joined_at` is the membership's start (0018); a demoted owner can no longer
-- mark one read, and an owner who joined later never sees it.
CREATE TRIGGER account_notice_reads_by_recipient
BEFORE INSERT ON account_notice_reads
WHEN NOT EXISTS (
  SELECT 1 FROM account_notices n
  JOIN account_members m ON m.account_id = n.account_id
  WHERE n.id = NEW.notice_id AND m.user_id = NEW.user_id AND m.role = 'owner'
    AND julianday(m.joined_at) <= julianday(n.created_at)
)
BEGIN
  SELECT RAISE(ABORT, 'only a recipient reads a notice');
END;
CREATE TRIGGER account_notice_reads_once
BEFORE UPDATE ON account_notice_reads
BEGIN
  SELECT RAISE(ABORT, 'a notice is read once');
END;
CREATE TRIGGER account_notice_reads_never_replaced
BEFORE INSERT ON account_notice_reads
WHEN EXISTS (SELECT 1 FROM account_notice_reads WHERE notice_id = NEW.notice_id AND user_id = NEW.user_id)
BEGIN
  SELECT RAISE(ABORT, 'a notice is read once');
END;

-- Deletion (0047's pattern: triggers, not `ON DELETE CASCADE`, which SQLite cannot add to the parents' keys). The
-- read marks go with their notice (so the prune's DELETE takes them along), with their user, and the notices with
-- their account. The audit keeps the history of what each notice told; nothing else references these rows.
CREATE TRIGGER account_notices_delete_reads
BEFORE DELETE ON account_notices
BEGIN
  DELETE FROM account_notice_reads WHERE notice_id = OLD.id;
END;
CREATE TRIGGER accounts_delete_account_notices
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM account_notices WHERE account_id = OLD.id;
END;
CREATE TRIGGER users_delete_account_notice_reads
BEFORE DELETE ON users
BEGIN
  DELETE FROM account_notice_reads WHERE user_id = OLD.id;
END;

-- A device belongs to a user (decision 2a): the notice's push goes only to its recipients' devices, and the cap of
-- ten (`PUSH_MAX_SUBSCRIPTIONS`) is per user. SQLite adds a REFERENCES column only with a NULL default under foreign
-- keys, so `user_id` is nullable, and NULL has one meaning: a device of the environment's owner registered while
-- that owner has no user row yet (the Access door before the explicit link, the local bypass). Such a row is adopted
-- by the first user identity that re-subscribes its endpoint (the owner's own browser: the endpoint is a capability
-- only it holds), and a row with a user never changes hands — a different user's upsert of the same endpoint is
-- refused, by `PushSubscriptionsRepo` and by the trigger below.
ALTER TABLE push_subscriptions ADD COLUMN user_id TEXT REFERENCES users (id);
-- The console language at subscribe time (slice 2 of #793 writes it); `ru` is what the hooks fan-out sends today.
ALTER TABLE push_subscriptions ADD COLUMN language TEXT NOT NULL DEFAULT 'ru' CHECK (language IN ('ru', 'en'));
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- Backfill: every existing device is the environment owner's, so it goes to the user 0018 seeded for them
-- (`OWNER_USER_ID`) — when that row exists. 0018 creates it only from an unambiguous owner connection; without one,
-- the rows stay NULL (see above) rather than name a user that is not there.
UPDATE push_subscriptions
SET user_id = '01M6YSNJ000000000000000002'
WHERE user_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE id = '01M6YSNJ000000000000000002');

CREATE TRIGGER push_subscriptions_user_kept
BEFORE UPDATE OF user_id ON push_subscriptions
WHEN OLD.user_id IS NOT NULL AND NEW.user_id IS NOT OLD.user_id
BEGIN
  SELECT RAISE(ABORT, 'a push subscription keeps its user');
END;
-- `INSERT OR REPLACE` through the endpoint would hand a device to another user without the UPDATE trigger firing.
-- The repo's upsert updates the row it may, then inserts `WHERE NOT EXISTS`, never through `ON CONFLICT`.
CREATE TRIGGER push_subscriptions_never_replaced
BEFORE INSERT ON push_subscriptions
WHEN EXISTS (SELECT 1 FROM push_subscriptions WHERE endpoint = NEW.endpoint)
BEGIN
  SELECT RAISE(ABORT, 'a push subscription keeps its user');
END;
-- A user's devices go with the user (their keys are the user's browser's).
CREATE TRIGGER users_delete_push_subscriptions
BEFORE DELETE ON users
BEGIN
  DELETE FROM push_subscriptions WHERE user_id = OLD.id;
END;
