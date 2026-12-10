-- #1323: a decision records every question it answered (the texts the owner saw, the team's recommendation and the
-- owner's choice), the revision of the question set it binds to, and the item's strictest owner:* category. An
-- approve on an option card carries questions and their revision; a reject on one carries the revision only, so the
-- revision is answered once whichever way.
-- Rows written before this migration, and imported rows without them, keep NULLs (#1327 shows what they have).
ALTER TABLE owner_decisions ADD COLUMN revision TEXT;
ALTER TABLE owner_decisions ADD COLUMN questions TEXT;
ALTER TABLE owner_decisions ADD COLUMN category TEXT;

-- Shape, judged once at insert (the table is append-only: 0014's UPDATE/DELETE triggers still cover every column).
-- `IS NOT` rather than `<>`: a missing key reads NULL, and NULL <> 'integer' would let it through.
CREATE TRIGGER owner_decisions_choices_shape
BEFORE INSERT ON owner_decisions
WHEN (NEW.questions IS NOT NULL AND NEW.revision IS NULL)
  OR (NEW.revision IS NOT NULL AND (length(NEW.revision) <> 64 OR NEW.revision GLOB '*[^0-9a-f]*'))
  OR (NEW.questions IS NOT NULL AND NEW.command <> 'approve')
  OR (NEW.questions IS NOT NULL AND (
        NOT json_valid(NEW.questions) OR json_type(NEW.questions) IS NOT 'array'
        OR json_array_length(NEW.questions) NOT BETWEEN 1 AND 20 OR length(NEW.questions) > 65536
        OR EXISTS (
          SELECT 1 FROM json_each(NEW.questions) q
          WHERE json_type(q.value, '$.n') IS NOT 'integer'
             OR json_type(q.value, '$.text') IS NOT 'text'
             OR length(json_extract(q.value, '$.text')) NOT BETWEEN 1 AND 500
             OR json_type(q.value, '$.options') IS NOT 'array'
             OR json_array_length(q.value, '$.options') NOT BETWEEN 2 AND 8
             OR json_type(q.value, '$.recommended') IS NOT 'text'
             OR json_extract(q.value, '$.recommended') NOT GLOB '[a-h]'
             OR json_type(q.value, '$.chosen') IS NOT 'text'
             OR json_extract(q.value, '$.chosen') NOT GLOB '[a-h]'
             OR EXISTS (
               SELECT 1 FROM json_each(q.value, '$.options') o
               WHERE json_type(o.value, '$.letter') IS NOT 'text'
                  OR json_extract(o.value, '$.letter') NOT GLOB '[a-h]'
                  OR json_type(o.value, '$.text') IS NOT 'text'
                  OR length(json_extract(o.value, '$.text')) NOT BETWEEN 1 AND 300
             )
        )))
  OR (NEW.category IS NOT NULL AND NEW.category NOT IN ('money', 'scope', 'release', 'access', 'legal', 'design'))
BEGIN
  SELECT RAISE(ABORT, 'owner_decisions choices must be a bounded question set with one chosen and one recommended letter');
END;

-- «Already answered» by revision (§3 step 5) and #1327's reads. UNIQUE: two different answers to one revision that
-- race past the route's read cannot both land; the route reads the constraint error as 409 already-answered.
CREATE UNIQUE INDEX owner_decisions_item_revision ON owner_decisions (item_id, revision) WHERE revision IS NOT NULL;

-- GitHub mode: the revision an answer comment bound to, for the exact «already answered» and the lookup (#120).
ALTER TABLE own_writes ADD COLUMN revision TEXT;
CREATE INDEX own_writes_revision ON own_writes (repo, issue_number, revision) WHERE revision IS NOT NULL;
