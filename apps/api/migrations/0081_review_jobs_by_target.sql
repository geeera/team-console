-- The ended reviews of one pull request, head and role (#1636): `jobs_dedupe_live` holds the live ones only.
CREATE INDEX jobs_review_target ON jobs (dedupe_key) WHERE kind = 'review';
