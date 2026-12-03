-- When a pull request was opened and merged (#783 S1, analytics lead time and throughput). Both are the provider's
-- times in `toISOString` form, written by the hooks Worker's `pull_request` deliveries and the api Worker's sync
-- (`PullRequestsRepo.upsert`); `merged_at` once set is never cleared by a later write.
-- No backfill: an existing row fills in on its next delivery or sync, and analytics falls back to the item's `done`
-- time until then (a backfill job would read every pull request through the provider for numbers that self-heal).
ALTER TABLE pull_requests ADD COLUMN opened_at TEXT CHECK (
  opened_at IS NULL OR (
    length(opened_at) = 24
    AND strftime('%Y-%m-%dT%H:%M:%fZ', opened_at) IS opened_at
  )
);
ALTER TABLE pull_requests ADD COLUMN merged_at TEXT CHECK (
  merged_at IS NULL OR (
    length(merged_at) = 24
    AND strftime('%Y-%m-%dT%H:%M:%fZ', merged_at) IS merged_at
  )
);
-- Analytics reads merged pull requests of a project by time range.
CREATE INDEX pull_requests_merged ON pull_requests (project_slug, merged_at) WHERE merged_at IS NOT NULL;
