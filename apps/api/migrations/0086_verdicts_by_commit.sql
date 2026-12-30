-- "Changes requested" holds on its commit in every pull request of the project (#1567): read by commit and role.
CREATE INDEX verdicts_commit ON verdicts (project_slug, head_sha, role);
