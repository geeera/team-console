-- The `design-revision` job kind (#1172, #780 S7): the project's `ui-designer` applies one design revision of the
-- owner's in the design pull request and answers it. 0045 made kinds a lookup, so a new kind is this INSERT.
INSERT INTO job_kinds (kind) VALUES ('design-revision');
