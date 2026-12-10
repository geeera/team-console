-- Structured links between console-tracker items (#1324 slice 3): a task's epic (`parent`) and the items it waits
-- for (`blocked-by`). «До цели» counts an epic's done of total and names what blocks an item from these rows alone,
-- never from free text. Written only through `PUT …/items/:key/links` (`ItemLinksRepo`), which also refuses cycles;
-- #437's import maps GitHub sub-issues and dependencies onto the same rows.
CREATE TABLE item_links (
  project_slug    TEXT NOT NULL,
  item_id         INTEGER NOT NULL,                  -- the child, or the blocked item
  target_id       INTEGER NOT NULL,                  -- the parent, or the blocker
  kind            TEXT NOT NULL CHECK (kind IN ('parent', 'blocked-by')),
  created_at      TEXT NOT NULL,
  created_by_kind TEXT NOT NULL CHECK (created_by_kind IN ('owner', 'job', 'runner', 'system', 'import')),
  PRIMARY KEY (item_id, kind, target_id),
  CHECK (item_id <> target_id),
  -- Both ends belong to the link's project: a link never crosses projects.
  FOREIGN KEY (item_id, project_slug) REFERENCES items (id, project_slug),
  FOREIGN KEY (target_id, project_slug) REFERENCES items (id, project_slug)
);
-- One epic per item.
CREATE UNIQUE INDEX item_links_one_parent ON item_links (item_id) WHERE kind = 'parent';
-- An epic's children and an item's dependants, read by «До цели» per project.
CREATE INDEX item_links_target ON item_links (project_slug, kind, target_id);
