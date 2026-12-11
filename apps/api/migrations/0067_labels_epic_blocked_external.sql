-- Plugin 0.12.0 adds two builtin labels (product-team-plugin#59, «До цели» #1324): `epic` and `blocked:external`.
-- `switchTracker` seeds LABELS_SEED only at cutover, so projects already on the console tracker get them here; rows
-- must match labels-seed.json (labels-epic-blocked-external.spec.ts). An owner label of the same name is kept.
INSERT INTO labels (project_slug, name, color, description, builtin)
SELECT slug, 'epic', '3e4b9e', 'An epic: its tasks link to it (`backlog link N --epic E`)', 1
FROM projects WHERE tracker = 'console'
ON CONFLICT (project_slug, name) DO NOTHING;

INSERT INTO labels (project_slug, name, color, description, builtin)
SELECT slug, 'blocked:external', 'f7c6c7', 'Waiting on someone outside the team; a comment on the item says who and what', 1
FROM projects WHERE tracker = 'console'
ON CONFLICT (project_slug, name) DO NOTHING;
