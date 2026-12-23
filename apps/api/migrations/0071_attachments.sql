-- Files on tasks, comments and (#1553, slice 4) chat messages (#1555, ADR 0016; threat model
-- docs/security/1555-file-attachments.md). The bytes live in the private R2 bucket `FILES` under `a/<account>/<id>`,
-- a key the server builds and never sends; these rows decide who reaches them. `AttachmentsRepo` is the only reader and
-- writer. Ids are ULIDs and times ISO 8601 UTC text, CHECKed as 0053's.
--
-- Row budget (ADR 0016 "Limits"): D1 stops answering for the day after 100,000 rows written, and an index entry counts
-- as a written row. So `attachments` is WITHOUT ROWID (no second copy of its key), indexes are few, and the counters
-- are WITHOUT ROWID tables with no index but their key. `attachments.spec.ts` (rows written) holds the estimate.

CREATE TABLE attachments (
  id               TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26 AND id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  account_id       TEXT NOT NULL REFERENCES accounts (id),
  project_slug     TEXT NOT NULL REFERENCES projects (slug),
  -- NULL for the Access owner before the identity link and the local bypass (0053's `author_user_id`). An id, not a
  -- REFERENCES: the file keeps its uploader whatever happens to the user row.
  uploader_user_id TEXT CHECK (
    uploader_user_id IS NULL OR (length(uploader_user_id) = 26 AND uploader_user_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*')
  ),
  -- Cleaned by the route (threat model F5); the schema refuses what would break a header or a path all the same.
  name             TEXT NOT NULL CHECK (
    length(name) BETWEEN 1 AND 200
    AND name NOT GLOB ('*[' || char(1) || '-' || char(31) || char(127) || '/\]*')
  ),
  -- The declared size, reserved before the first byte (decision 3); complete compares the stored object with it.
  size_bytes       INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 200000000),
  -- Decided by content at complete (`sniffFile`, decision 4); NULL while uploading.
  media_type       TEXT CHECK (media_type IS NULL OR media_type IN (
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime',
    'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/mp4', 'application/pdf', 'text/plain',
    'application/octet-stream'
  )),
  kind             TEXT CHECK (kind IS NULL OR kind IN ('image', 'video', 'audio', 'pdf', 'text', 'file')),
  state            TEXT NOT NULL CHECK (state IN ('uploading', 'ready', 'deleted')),
  -- The R2 multipart upload; set once, right after the reservation.
  upload_id        TEXT CHECK (upload_id IS NULL OR length(upload_id) BETWEEN 1 AND 1024),
  -- The console's per-file key: a repeated create answers the first row (0053's `client_key` shape).
  client_key       TEXT NOT NULL CHECK (length(client_key) BETWEEN 8 AND 64 AND client_key NOT GLOB '*[^0-9A-Za-z:_-]*'),
  -- A key frame of a video (decision 8) and its time. The cascade only matters on an account's deletion, where the
  -- frames are deleted first anyway (`accounts_delete_attachments`).
  parent_id        TEXT REFERENCES attachments (id) ON DELETE CASCADE,
  frame_ms         INTEGER CHECK (frame_ms IS NULL OR frame_ms BETWEEN 0 AND 86400000),
  -- Every part request, repeats included: the `2 × parts` cap is judged against it inside the part's UPDATE.
  parts_received   INTEGER NOT NULL DEFAULT 0 CHECK (parts_received >= 0),
  created_at       TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  ready_at         TEXT CHECK (
    ready_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', ready_at) IS substr(ready_at, 1, 19) AND substr(ready_at, -1) = 'Z')
  ),
  deleted_at       TEXT CHECK (
    deleted_at IS NULL
    OR (strftime('%Y-%m-%dT%H:%M:%S', deleted_at) IS substr(deleted_at, 1, 19) AND substr(deleted_at, -1) = 'Z')
  ),
  deleted_reason   TEXT CHECK (deleted_reason IS NULL OR deleted_reason IN ('owner', 'expired', 'abandoned')),
  CHECK ((parent_id IS NULL) = (frame_ms IS NULL)),
  CHECK ((media_type IS NULL) = (kind IS NULL)),
  CHECK (state <> 'ready' OR (media_type IS NOT NULL AND ready_at IS NOT NULL)),
  CHECK ((state = 'deleted') = (deleted_at IS NOT NULL)),
  CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))
) WITHOUT ROWID;
-- The replay guard: one file per key per project.
CREATE UNIQUE INDEX attachments_client_key ON attachments (project_slug, client_key);
-- The account's hourly uploads and bytes, judged inside the create's INSERT over the last hour's rows alone (at most
-- `ATTACHMENT_UPLOADS_PER_HOUR`), and an account's deletion. Stored bytes are `attachment_account_bytes`, never a sum.
CREATE INDEX attachments_account ON attachments (account_id, created_at);
-- A video's live frames (the frame cap, the frames' deletion with their video); written for frames only, and left
-- when a frame is deleted, so no read of it walks deleted frames.
CREATE INDEX attachments_frames ON attachments (parent_id) WHERE parent_id IS NOT NULL AND state <> 'deleted';

-- Tenant (ADR 0008): the row's account is its project's, always.
CREATE TRIGGER attachments_account_of_project
BEFORE INSERT ON attachments
WHEN NEW.account_id IS NOT (SELECT account_id FROM projects WHERE slug = NEW.project_slug)
BEGIN
  SELECT RAISE(ABORT, 'an attachment belongs to its project''s account');
END;

-- A frame belongs to a video of the same project, and a frame has no frames of its own.
CREATE TRIGGER attachments_frame_of_video
BEFORE INSERT ON attachments
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM attachments
  WHERE id = NEW.parent_id AND project_slug = NEW.project_slug AND kind = 'video' AND parent_id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'a key frame belongs to a video of the same project');
END;

-- What a file is and whose it is never changes; only its state moves, and only forwards.
CREATE TRIGGER attachments_identity_kept
BEFORE UPDATE ON attachments
WHEN NEW.id IS NOT OLD.id OR NEW.account_id IS NOT OLD.account_id OR NEW.project_slug IS NOT OLD.project_slug
  OR NEW.uploader_user_id IS NOT OLD.uploader_user_id OR NEW.name IS NOT OLD.name
  OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.client_key IS NOT OLD.client_key
  OR NEW.parent_id IS NOT OLD.parent_id OR NEW.frame_ms IS NOT OLD.frame_ms OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'an attachment keeps what it is');
END;

-- `deleted` is final: the row stays as the record ("Файл удалён"), its object is in the purge outbox.
CREATE TRIGGER attachments_deleted_final
BEFORE UPDATE ON attachments
WHEN OLD.state = 'deleted'
BEGIN
  SELECT RAISE(ABORT, 'a deleted attachment is final');
END;

-- `ready` never goes back to `uploading`, and what complete decided stays (threat model F15: no swap after the sniff).
CREATE TRIGGER attachments_ready_kept
BEFORE UPDATE ON attachments
WHEN OLD.state = 'ready' AND (
  NEW.state = 'uploading' OR NEW.media_type IS NOT OLD.media_type OR NEW.kind IS NOT OLD.kind
  OR NEW.ready_at IS NOT OLD.ready_at OR NEW.upload_id IS NOT OLD.upload_id OR NEW.parts_received <> OLD.parts_received
)
BEGIN
  SELECT RAISE(ABORT, 'a ready attachment is only ever deleted');
END;

-- The multipart upload is named once; a second id would orphan the first upload's parts.
CREATE TRIGGER attachments_upload_id_once
BEFORE UPDATE OF upload_id ON attachments
WHEN OLD.upload_id IS NOT NULL AND NEW.upload_id IS NOT OLD.upload_id
BEGIN
  SELECT RAISE(ABORT, 'an attachment names its upload once');
END;

-- `INSERT OR REPLACE` would rewrite a row through its id or client key without an UPDATE trigger firing (0018's
-- `*_never_replaced`). The writer inserts with `WHERE NOT EXISTS` and reads `changes()`.
CREATE TRIGGER attachments_never_replaced
BEFORE INSERT ON attachments
WHEN EXISTS (
  SELECT 1 FROM attachments WHERE id = NEW.id OR (project_slug = NEW.project_slug AND client_key = NEW.client_key)
)
BEGIN
  SELECT RAISE(ABORT, 'an attachment is never replaced');
END;

-- Where a file shows (decision 5): exactly one of an item, a comment or a chat message, written in that row's batch.
-- The cascades matter only when the target goes with its account: items and comments are never deleted (0013), and
-- an account's chat messages may be deleted before or after its attachments (`accounts_delete_*` fire in an order of
-- SQLite's choosing), so a link never blocks either.
CREATE TABLE attachment_links (
  id              INTEGER PRIMARY KEY,
  attachment_id   TEXT NOT NULL REFERENCES attachments (id) ON DELETE CASCADE,
  item_id         INTEGER REFERENCES items (id) ON DELETE CASCADE,
  comment_id      INTEGER REFERENCES comments (id) ON DELETE CASCADE,
  chat_message_id TEXT REFERENCES chat_messages (id) ON DELETE CASCADE,
  created_at      TEXT NOT NULL CHECK (
    strftime('%Y-%m-%dT%H:%M:%S', created_at) IS substr(created_at, 1, 19) AND substr(created_at, -1) = 'Z'
  ),
  CHECK ((item_id IS NOT NULL) + (comment_id IS NOT NULL) + (chat_message_id IS NOT NULL) = 1)
);
-- "Is it sent?" and "linked to what?" for the reader rule, the link rule and the sweeps.
CREATE INDEX attachment_links_attachment ON attachment_links (attachment_id);
-- One link per file and target; each a target's list of files.
CREATE UNIQUE INDEX attachment_links_item ON attachment_links (item_id, attachment_id) WHERE item_id IS NOT NULL;
CREATE UNIQUE INDEX attachment_links_comment ON attachment_links (comment_id, attachment_id) WHERE comment_id IS NOT NULL;
CREATE UNIQUE INDEX attachment_links_chat ON attachment_links (chat_message_id, attachment_id)
  WHERE chat_message_id IS NOT NULL;

-- The schema's fence beside the link rule (threat model F3): a link names a ready file (never a frame, which shows
-- with its video) of the target's own project. The link rule makes an unlinkable id NULL, and this refuses it, so the
-- whole batch (the comment or item included) is rolled back rather than written without its files.
CREATE TRIGGER attachment_links_ready_file_of_project
BEFORE INSERT ON attachment_links
WHEN NOT EXISTS (
  SELECT 1 FROM attachments a
  WHERE a.id = NEW.attachment_id AND a.state = 'ready' AND a.parent_id IS NULL AND a.project_slug IS CASE
    WHEN NEW.item_id IS NOT NULL THEN (SELECT project_slug FROM items WHERE id = NEW.item_id)
    WHEN NEW.comment_id IS NOT NULL THEN (
      SELECT i.project_slug FROM comments c JOIN items i ON i.id = c.item_id WHERE c.id = NEW.comment_id
    )
    ELSE (SELECT project_slug FROM chat_messages WHERE id = NEW.chat_message_id)
  END
)
BEGIN
  SELECT RAISE(ABORT, 'an attachment link names a ready file of the target''s project');
END;

CREATE TRIGGER attachment_links_append_only
BEFORE UPDATE ON attachment_links
BEGIN
  SELECT RAISE(ABORT, 'an attachment link is never changed');
END;

-- The deletion outbox (decision 9): the key (and an unfinished upload's id) of every object whose row was deleted or
-- left `deleted`. The Cron deletes the object or aborts the upload, then this row; its bytes count in every cap until
-- then. No foreign key: a purge outlives its row and its account.
CREATE TABLE attachment_purges (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT NOT NULL CHECK (length(account_id) = 26 AND account_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  object_key      TEXT NOT NULL CHECK (object_key GLOB 'a/*/*' AND length(object_key) = 55),
  upload_id       TEXT,
  size_bytes      INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at      TEXT NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at TEXT
);

-- The Cron's order (fewest attempts first), so each tick reads only the entries it takes even while R2 keeps
-- refusing a backlog (threat model F20); one index row per purge, written on the deletion path, never budgeted.
CREATE INDEX attachment_purges_due ON attachment_purges (attempts, id);

CREATE TRIGGER attachments_purge_when_deleted
AFTER UPDATE OF state ON attachments
WHEN NEW.state = 'deleted' AND OLD.state <> 'deleted'
BEGIN
  INSERT INTO attachment_purges (account_id, object_key, upload_id, size_bytes, created_at)
  VALUES (
    OLD.account_id, 'a/' || OLD.account_id || '/' || OLD.id,
    CASE WHEN OLD.state = 'uploading' THEN OLD.upload_id END, OLD.size_bytes, NEW.deleted_at
  );
END;

-- A row deleted outright (only with its account) leaves its object to the outbox too, unless it was `deleted` before
-- and its purge is already queued or done.
CREATE TRIGGER attachments_purge_when_removed
AFTER DELETE ON attachments
WHEN OLD.state <> 'deleted'
BEGIN
  INSERT INTO attachment_purges (account_id, object_key, upload_id, size_bytes, created_at)
  VALUES (
    OLD.account_id, 'a/' || OLD.account_id || '/' || OLD.id,
    CASE WHEN OLD.state = 'uploading' THEN OLD.upload_id END, OLD.size_bytes, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
END;

-- Bytes each account holds against its cap (decision 3, threat model F20): added in the statement that inserts an
-- attachment row (its reservation), taken off only when that file's purge row leaves the outbox after R2 deleted the
-- object, so an unfinished upload, a live file and an object waiting for deletion all count, and a failing purge keeps
-- counting while it retries. One row per account, so a create reads its cap in one row and the environment's in one
-- row per account, however many files were ever written. Only the triggers below write it; the row goes once it is
-- back at zero (an account's deletion: once its last purge is done).
CREATE TABLE attachment_account_bytes (
  account_id TEXT PRIMARY KEY NOT NULL CHECK (length(account_id) = 26 AND account_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  bytes      INTEGER NOT NULL CHECK (bytes >= 0)
) WITHOUT ROWID;

CREATE TRIGGER attachments_bytes_reserved
AFTER INSERT ON attachments
BEGIN
  INSERT INTO attachment_account_bytes (account_id, bytes) VALUES (NEW.account_id, NEW.size_bytes)
  ON CONFLICT (account_id) DO UPDATE SET bytes = bytes + excluded.bytes;
END;

-- Every attachment row queues exactly one purge (on `deleted`, or on its removal while not deleted), so the bytes it
-- added leave exactly once. A purge row is only ever deleted after its object is gone (`AttachmentsRepo.purgeDone`).
CREATE TRIGGER attachment_purges_bytes_released
AFTER DELETE ON attachment_purges
BEGIN
  UPDATE attachment_account_bytes SET bytes = bytes - OLD.size_bytes WHERE account_id = OLD.account_id;
  DELETE FROM attachment_account_bytes WHERE account_id = OLD.account_id AND bytes = 0;
END;

-- A purge's size and account are what was added; nothing rewrites them.
CREATE TRIGGER attachment_purges_size_kept
BEFORE UPDATE OF account_id, object_key, size_bytes ON attachment_purges
BEGIN
  SELECT RAISE(ABORT, 'a purge keeps its object and size');
END;

-- A video's frames follow it when it is deleted, in the same statement, with its reason (ADR 0016 "Limits").
CREATE TRIGGER attachments_frames_follow_video
AFTER UPDATE OF state ON attachments
WHEN NEW.state = 'deleted' AND OLD.state <> 'deleted' AND NEW.parent_id IS NULL AND NEW.kind = 'video'
BEGIN
  UPDATE attachments SET state = 'deleted', deleted_at = NEW.deleted_at, deleted_reason = NEW.deleted_reason
  WHERE parent_id = NEW.id AND state <> 'deleted';
END;

-- Where each retention pass of the Cron stopped (`AttachmentsRepo.sweepRetention`), so a pass reads only the rows
-- that became due since, never the history: `abandoned` walks attachment ids (creation ULIDs) up to a day ago; the
-- `expired-*` passes walk items by `closed_at` and chat messages by id up to the retention days ago.
CREATE TABLE attachment_sweeps (
  name TEXT PRIMARY KEY NOT NULL CHECK (name IN (
    'abandoned', 'expired-items-video', 'expired-items-other', 'expired-chat-video', 'expired-chat-other'
  )),
  at   TEXT NOT NULL,
  ref  TEXT NOT NULL
) WITHOUT ROWID;

-- Items by closing, for the expiry pass; only closed items have an entry, so an open item's writes never touch it.
CREATE INDEX items_closed ON items (closed_at, id) WHERE closed_at IS NOT NULL;

-- R2 operations per UTC day per account (decision 10): one row per counted request, judged against the environment's
-- sum and the account's half of it inside the same statement.
CREATE TABLE attachment_usage (
  day        TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  account_id TEXT NOT NULL CHECK (length(account_id) = 26 AND account_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  writes     INTEGER NOT NULL DEFAULT 0 CHECK (writes >= 0),
  reads      INTEGER NOT NULL DEFAULT 0 CHECK (reads >= 0),
  PRIMARY KEY (day, account_id)
) WITHOUT ROWID;

-- A job's content requests and the bytes of the files it asked for (threat model F12/F20). No foreign key: jobs are
-- never deleted, and the sweep drops the rows of jobs long finished.
CREATE TABLE attachment_job_usage (
  job_id   TEXT PRIMARY KEY NOT NULL CHECK (length(job_id) = 26 AND job_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  bytes    INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0)
) WITHOUT ROWID;

-- Deleted with its account (0047's pattern), whatever order SQLite runs the other `accounts_delete_*` triggers in:
-- links go by cascade if chat messages went first, frames before their videos, and every object not yet `deleted`
-- lands in the outbox by `attachments_purge_when_removed`. Projects go before their account (0018), so in practice
-- this runs once T-6 deletes an account's projects in the same transaction.
CREATE TRIGGER accounts_delete_attachments
BEFORE DELETE ON accounts
BEGIN
  DELETE FROM attachment_links WHERE attachment_id IN (SELECT id FROM attachments WHERE account_id = OLD.id);
  DELETE FROM attachments WHERE account_id = OLD.id AND parent_id IS NOT NULL;
  DELETE FROM attachments WHERE account_id = OLD.id;
  DELETE FROM attachment_usage WHERE account_id = OLD.id;
END;
