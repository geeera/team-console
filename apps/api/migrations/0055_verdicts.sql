-- Review verdicts and registered role keys (#1102, Phase 2-C S1; ADR 0006 "Role keys and the gate", threat model C3,
-- C4). A verdict is a row only a console-enqueued `review` job of the right role could have written: its runner signs
-- the canonical payload (`@shared/contracts` `canonicalVerdictPayload`) with that job's role key, and the api Worker
-- verifies it before the INSERT. Rows are append-only. No backfill: every table and column here starts empty.

-- A role key's RFC 7638 thumbprint (base64url SHA-256): what `POST /runner/keys` is idempotent on. Nullable only
-- because rows written before 2-C (none in practice) carry none; `RoleKeysRepo` always writes it. One key, one row:
-- the same public key never serves two runners or two roles.
ALTER TABLE role_keys ADD COLUMN thumbprint TEXT CHECK (
  thumbprint IS NULL OR (length(thumbprint) = 43 AND thumbprint NOT GLOB '*[^A-Za-z0-9_-]*')
);
CREATE UNIQUE INDEX role_keys_thumbprint ON role_keys (thumbprint) WHERE thumbprint IS NOT NULL;

-- The thumbprint is part of the key's identity (0023 `role_keys_identity_kept` covers the other columns).
CREATE TRIGGER role_keys_thumbprint_kept
BEFORE UPDATE OF thumbprint ON role_keys
WHEN NEW.thumbprint IS NOT OLD.thumbprint
BEGIN
  SELECT RAISE(ABORT, 'role keys keep their identity');
END;

-- Which gate decides a merge (owner decision D5: per project, owner-only, audited). `github` keeps the GitHub-era
-- gate authoritative and the console's in shadow; S2 writes it, nothing in this slice does.
ALTER TABLE projects ADD COLUMN gate_source TEXT NOT NULL DEFAULT 'github' CHECK (gate_source IN ('github', 'console'));

-- The head comes from another repository than the project's (1) or the same (0); NULL until a delivery or a sync
-- says (S2 fills it). A fork head is never reviewed or judged: the verdicts route refuses `head_fork = 1`.
ALTER TABLE pull_requests ADD COLUMN head_fork INTEGER CHECK (head_fork IS NULL OR head_fork IN (0, 1));

CREATE TABLE verdicts (
  id              TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id      TEXT NOT NULL REFERENCES accounts (id),
  project_slug    TEXT NOT NULL REFERENCES projects (slug),
  pull_request_id INTEGER NOT NULL REFERENCES pull_requests (id),
  pr_number       INTEGER NOT NULL CHECK (pr_number >= 1),
  head_sha        TEXT NOT NULL CHECK (length(head_sha) = 40 AND head_sha NOT GLOB '*[^0-9a-f]*'),
  role            TEXT NOT NULL CHECK (role IN ('qa', 'reviewer', 'security')),
  verdict         TEXT NOT NULL CHECK (verdict IN ('approved', 'changes-requested')),
  -- Plain text the reviewer wrote: data, hashed into the signed payload, never parsed for a verdict.
  body            TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) <= 16384),
  body_sha256     TEXT NOT NULL CHECK (length(body_sha256) = 64 AND body_sha256 NOT GLOB '*[^0-9a-f]*'),
  job_id          TEXT NOT NULL REFERENCES jobs (id),
  runner_id       TEXT NOT NULL REFERENCES runners (id),
  role_key_id     INTEGER NOT NULL REFERENCES role_keys (id),
  -- The exact signed text and its signature, kept so anyone can verify the row again against `role_keys`.
  payload         TEXT NOT NULL CHECK (length(payload) <= 1024 AND json_valid(payload)),
  signature       TEXT NOT NULL CHECK (length(signature) = 86 AND signature NOT GLOB '*[^A-Za-z0-9_-]*'),
  nonce           TEXT NOT NULL UNIQUE CHECK (length(nonce) = 22 AND nonce NOT GLOB '*[^A-Za-z0-9_-]*'),
  env             TEXT NOT NULL CHECK (length(env) BETWEEN 1 AND 64),
  issued_at       TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', issued_at) IS substr(issued_at, 1, 19) AND substr(issued_at, -1) = 'Z'
  ),
  created_at      TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  )
);
-- The gate reads the newest verdict per role on a pull request.
CREATE INDEX verdicts_latest ON verdicts (pull_request_id, role, created_at DESC);

-- Append-only: a verdict is never rewritten or withdrawn; a newer row on the same head supersedes it.
CREATE TRIGGER verdicts_never_updated
BEFORE UPDATE ON verdicts
BEGIN
  SELECT RAISE(ABORT, 'verdicts are append-only');
END;
CREATE TRIGGER verdicts_never_deleted
BEFORE DELETE ON verdicts
BEGIN
  SELECT RAISE(ABORT, 'verdicts are append-only');
END;
-- `INSERT OR REPLACE` would delete the row it conflicts with without firing the delete trigger; both conflicts are
-- refused here first. The nonce's message is the one the repo reads as a replay.
CREATE TRIGGER verdicts_never_replaced
BEFORE INSERT ON verdicts
WHEN EXISTS (SELECT 1 FROM verdicts WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'verdicts are append-only');
END;
CREATE TRIGGER verdicts_nonce_once
BEFORE INSERT ON verdicts
WHEN EXISTS (SELECT 1 FROM verdicts WHERE nonce = NEW.nonce)
BEGIN
  SELECT RAISE(ABORT, 'a verdict nonce is used once');
END;
-- The signing key is live at the insert, and is the runner's key for the verdict's role: a key rotated or revoked
-- (with its runner) while the review ran records nothing, whatever the route read before.
CREATE TRIGGER verdicts_key_live
BEFORE INSERT ON verdicts
WHEN NOT EXISTS (
  SELECT 1 FROM role_keys
  WHERE id = NEW.role_key_id AND runner_id = NEW.runner_id AND role = NEW.role AND revoked_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'a verdict needs a live role key');
END;
