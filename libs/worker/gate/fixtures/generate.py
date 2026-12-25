#!/usr/bin/env python3
"""Golden fixtures for @worker/gate, produced by the product-team plugin itself (team-console#1103).

The gate's source of truth is the plugin's `scripts/ptlib/review.py`; the copy vendored under `.claude/product-team`
may lag it, so this script reads a plugin checkout named on the command line, never the vendored copy:

    git clone https://github.com/geeera/product-team-plugin /tmp/ptp && git -C /tmp/ptp checkout <commit>
    python3 -I libs/worker/gate/fixtures/generate.py --plugin /tmp/ptp

review.json  — the pure functions of `ptlib/review.py` (and the `security_paths:` reader and the console-policy
               mapping they need), over the inputs of the plugin's `tests/test_review.py` plus the edges the port
               must keep.
pr-gate.json — the real `pr gate` of `scripts/pr` inside a console job, GitHub and the console stubbed, one entry per
               scenario: the TypeScript composition must return the same keys and values.

Both record `source.commit` and a SHA-256 of every plugin file they were produced from: the plugin's own test
(S4, team-console#1105) fails when its copy of these fixtures and its code part.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True

OUT = Path(__file__).resolve().parent
SOURCES = ("scripts/pr", "scripts/ptlib/review.py", "scripts/ptlib/project.py", "scripts/ptlib/teamconfig.py",
           "tests/test_review.py")
HEAD = "abc"
BOT = "acme-review[bot]"


def rv(body, sha=HEAD, at="2026-09-27T10:00:00Z", **extra):
    return dict({"body": body, "commit_id": sha, "submitted_at": at}, **extra)


def source(plugin: Path) -> dict:
    commit = subprocess.run(["git", "-C", str(plugin), "rev-parse", "HEAD"], capture_output=True, text=True,
                            check=True).stdout.strip()
    dirty = subprocess.run(["git", "-C", str(plugin), "status", "--porcelain", "--", *SOURCES], capture_output=True,
                           text=True, check=True).stdout.strip()
    if dirty:
        sys.exit(f"the plugin checkout has local changes to {', '.join(SOURCES)}: fixtures must name a commit")
    return {"repo": "geeera/product-team-plugin", "commit": commit,
            "sha256": {name: hashlib.sha256((plugin / name).read_bytes()).hexdigest() for name in SOURCES}}


def runs(paths: list):
    """Long path lists (the 3000-file GitHub cap) as [path, count] runs, so the fixture stays reviewable."""
    if len(paths) <= 50:
        return paths
    out: list = []
    for path in paths:
        if out and out[-1][0] == path:
            out[-1][1] += 1
        else:
            out.append([path, 1])
    return {"runs": out}


def outcome(fn, *args, **kwargs) -> dict:
    """{"result": …} or {"error": str(ValueError)}: the port must raise with the same text."""
    try:
        return {"result": fn(*args, **kwargs)}
    except ValueError as exc:
        return {"error": str(exc)}


def review_cases(review, project, teamconfig) -> dict:
    runner_yml = ('review:\n  qa: always\nsecurity_paths:            # the runner workflow template (team-console#788)\n'
                  '  - "apps/runner/templates/**"\n  - libs/shared/actions-workflow/**\n'
                  '  - apps/runner/src/actions-template.spec.ts\nteam:\n  plugin_ref: stable\n')
    runner_globs = project.security_paths_from_text(runner_yml)

    security_inputs = [
        *[([p], [], []) for p in (
            "apps/api/src/auth/auth.controller.ts", "apps/api/src/purchases/apple-jws.ts",
            "libs/shared/staff-session/index.ts", "apps/api/src/uploads/presign.ts", "package.json",
            "apps/worker/pyproject.toml", ".github/workflows/ci.yml", "apps/api/Dockerfile",
            "apps/studio/src/styles/tokens.scss", "apps/reader/lib/src/shared/ui/tokens/colors.dart",
            "apps/api/src/auth/refresh-token.service.ts", ".github/actions/setup/action.yml", ".gitleaksignore",
            ".env.example", "apps/api/drizzle/0007_x.sql", "apps/api/src/sheets/internal-sheet-images.controller.ts",
            "apps/reader/ios/Podfile.lock", "apps/reader/android/app/build.gradle.kts", "firestore.rules", "bun.lockb",
            ".cspell.json", "docs/authors.md", "apps/backoffice/src/favicon.ico", "apps/backoffice/src/styles.scss",
            "apps/backoffice/src/app/users.page.ts", "admin/settings.ts", ".claude/settings.json",
            ".claude/agents/qa.md", ".claude/product-team/scripts/pr", ".claude/product-team/scripts/ptlib/review.py",
            ".product-team/project.yml", ".product-team/project.yaml", "apps/x/.product-team/project.yml", ".mcp.json",
            "CLAUDE.md", "AGENTS.md", ".github/CODEOWNERS", "apps/web/.claude/settings.json",
            "apps/web/.claude/agents/x.md", "CLAUDE.local.md", "apps/api/CLAUDE.md", "apps/api/src/roles.ts",
            "apps/api/src/rolesets.ts", "apps/api/src/tokens/x.ts", "apps/api/src/tokens.ts", "src/csp.ts",
            "src/cspell.ts", "Apps/API/Auth/X.TS", "apps/api/migrations/0001_init.sql", "apps/api/src/migration.ts",
            "apps/api/src/migrations-helper.ts", "docker-compose.override.yml", "requirements-dev.txt",
            "apps/api/src/user_data/export.ts", "apps/api/src/userdata.ts", ".env", "config/.env.local",
            "apps/api/src/session", "apps/x.sql\n", "a/.env\n", "CODEOWNERS\n", "admin/x.png\n", "admin/x.png\nx",
            "README.md", "apps/studio/src/app/stories/stories.page.ts",
        )],
        (["apps/studio/src/app/stories/stories.page.ts", "README.md"], [], []),
        ([], ["security"], []),
        (["README.md"], ["bug", "security"], []),
        (["README.md"], ["Security"], []),
        (["apps/api/src/auth/login.ts", "package.json", "README.md", "CLAUDE.md"], ["security"], []),
        *[([p], [], runner_globs) for p in ("apps/runner/templates/workflow.yml",
                                            "libs/shared/actions-workflow/src/render.ts",
                                            "apps/runner/src/actions-template.spec.ts", "apps/runner/src/main.ts",
                                            "libs/shared/ui/x.ts", "apps/api/src/auth/login.ts")],
        (["package.json"], [], ["package.json"]),
        (["Apps/Runner/Templates/X.yml"], [], runner_globs),
        (["a/b.ts"], [], ["  ", "a/**"]),
    ]
    security_reasons = [{"paths": p, "labels": l, "security_paths": g, **outcome(review.security_reasons, p, l, g)}
                        for p, l, g in security_inputs]
    security_reasons += [{"paths": ["x.ts"], "labels": [], "security_paths": [bad],
                          **outcome(review.security_reasons, ["x.ts"], [], [bad])}
                         for bad in ("{a,b}/**", "!apps/**", "src/[ab].ts", "./")]

    glob_inputs = [("apps/**", "apps/web/src/page.tsx"), ("apps/**", "apps.md"), ("apps/**", "docs/apps/x.md"),
                   ("apps/", "apps/x.ts"), ("*.ts", "tools/deep/gen.ts"), ("*.ts", "x.tsx"),
                   ("packages/*/src/**", "packages/ui/src/a/b.ts"), ("packages/*/src/**", "packages/ui/docs/a.md"),
                   ("**/migrations/**", "apps/api/migrations/1.sql"), ("/libs/**", "libs/a.ts"),
                   ("src/?.ts", "src/a.ts"), ("src/?.ts", "src/ab.ts"), ("apps/**", "Apps/Web/Page.TSX"),
                   ("./apps/**", "apps/x.ts"), ("././libs/", "libs/x.ts"), ("**", "a/b/c"), ("a/**/b", "a/b"),
                   ("a/**/b", "a/x/y/b"), ("a/**b", "a/x/yb"), ("*.config.*", "web/vite.config.ts"),
                   ("tsconfig*.json", "tsconfig.base.json"), ("a.b+c(d)$^|.ts", "a.b+c(d)$^|.ts"),
                   ("a.b+c(d)$^|.ts", "aXb+c(d)$^|.ts"), ("apps/**", "apps/x\ny.ts"), ("*.ts", "a/b.ts\n"),
                   ("  apps/** ", "apps/x.ts"), ("apps/*", "apps/"), ("apps/**", "apps/")]
    glob_regex = [{"pattern": p, "path": x, "what": None,
                   **outcome(lambda p=p, x=x: bool(review.glob_regex(p).match(x)))} for p, x in glob_inputs]
    glob_regex += [{"pattern": p, "path": "x", "what": what,
                    **outcome(lambda p=p, what=what: bool((review.glob_regex(p, what) if what else
                                                           review.glob_regex(p)).match("x")))}
                   for p in ("apps/{web,api}/**", "src/[ab].ts", "!docs/**", "", "./", "/", "  ", "it's{x}")
                   for what in (None, "security_paths")]

    code_inputs = [
        (["src/x.py", "tools/gen.ts", "docs/a.md"], list(project.DEFAULT_CODE_PATHS)),
        (["deploy/run.sh", "Makefile", "infra/main.tf", "web/index.html", "web/a.css", "web/b.scss", "x/mod.mts",
          "x/mod.cts", "site/page.astro", "ui/App.svelte", "ui/App.svelte.ts", "vite.config.ts", "tailwind.config.js",
          "tsconfig.json", "tsconfig.base.json", "SRC/Main.PY", "tools/Build.SH"], list(project.DEFAULT_CODE_PATHS)),
        (["docs/a.md", "README.md", ".github/CODEOWNERS", "notes.txt"], list(project.DEFAULT_CODE_PATHS)),
        (["apps/a.ts", "libs/b.ts", "docs/c.md"], ["apps/**", " ", "libs/**"]),
        (["apps/a.ts"], []),
    ]
    code_changes = [{"paths": p, "code_paths": c, **outcome(review.code_changes, p, c)} for p, c in code_inputs]
    code_changes.append({"paths": ["a.ts"], "code_paths": ["{a,b}.ts"], **outcome(review.code_changes, ["a.ts"],
                                                                                   ["{a,b}.ts"])})

    code_policy = project.review_policy_from_text("review:\n  reviewer: code\n  code_paths: [apps/**]\n")
    console_policy = teamconfig.review_policy({"revision": 7, "gates": {"qa": "code", "reviewer": "never",
                                                                       "code_paths": ["apps/**", "libs/**"],
                                                                       "max_rework_rounds": 2}})
    required_inputs = [
        (code_policy, [".github/workflows/ci.yml"], ["dependencies or CI: ci.yml"]),
        (code_policy, [f"apps/{i}.ts" for i in range(5)], []),
        (code_policy, [f"apps/{i}.ts" for i in range(3)], []),
        (code_policy, [f"apps/{i}.ts" for i in range(4)], ["a", "b", "c", "d", "e"]),
        (code_policy, ["docs/a.md"] * review.PR_FILES_LIMIT, []),
        (code_policy, ["apps/a.ts"] + ["docs/a.md"] * (review.PR_FILES_LIMIT - 1), []),
        (code_policy, ["docs/a.md"] * (review.PR_FILES_LIMIT - 1), []),
        (project.default_review_policy(), ["README.md"], []),
        (console_policy, ["apps/x.ts"], []),
        (console_policy, ["docs/x.md"], ["sensitive path: docs/x.md"]),
        ({"qa": "never", "reviewer": "never", "code_paths": []}, ["x"], []),
        ({"configured": True, "qa": "code", "reviewer": "always"}, ["x"], []),
        ({"source": "custom", "qa": "code", "reviewer": "code", "code_paths": ["x/**"]}, [], []),
    ]
    required_verdicts = []
    for policy, paths, security in required_inputs:
        entry = {"policy": policy, "paths": runs(paths), "security": security}
        try:
            roles, why = review.required_verdicts(policy, paths, security)
            entry.update(result={"roles": roles, "why": why})
        except ValueError as exc:
            entry.update(error=str(exc))
        required_verdicts.append(entry)

    gates_inputs = [
        (3, {"qa": "always", "reviewer": "code", "code_paths": ["apps/**"], "max_rework_rounds": 1}),
        (12, {"qa": "never", "reviewer": "always", "code_paths": ["apps/**", "libs/**", "tools/**"],
              "max_rework_rounds": 3}),
        (4, {"qa": "always", "reviewer": "code", "code_paths": ["apps/**", "src/[ab].ts"], "max_rework_rounds": 1}),
        (5, {"qa": "always", "reviewer": "code", "code_paths": ["{a,b}/**"], "max_rework_rounds": 1}),
    ]
    policy_from_gates = []
    for revision, gates in gates_inputs:
        entry = {"revision": revision, "gates": gates}
        try:
            entry["result"] = teamconfig.review_policy({"revision": revision, "gates": gates})
        except teamconfig.TeamConfigInvalid as exc:
            entry["error"] = {"field": exc.field, "detail": exc.detail, "message": str(exc)}
        policy_from_gates.append(entry)

    verdict_lines = ["QA: APPROVED", "qa: approved", "REVIEW: CHANGES REQUESTED", "  SECURITY:   approved  ",
                     "Looks fine. QA: APPROVED", "QA: APPROVED (conditional on CI): do not merge until",
                     "QA: APPROVED (conditional on CI)", "QA:APPROVED", "QA: CHANGES  REQUESTED", "DEV: APPROVED",
                     "", "QA: APPROVED\n", "Review: Changes Requested"]
    verdict = [{"line": line, "result": list(review.verdict(line)) if review.verdict(line) else None}
               for line in verdict_lines]

    team, owner = {"login": "acme-team[bot]"}, {"login": "geeera"}
    gate_inputs = [
        ([rv("QA: APPROVED"), rv("REVIEW: APPROVED")], False, [], ("QA", "REVIEW")),
        ([rv("QA: APPROVED"), rv("REVIEW: APPROVED")], True, [], ("QA", "REVIEW")),
        ([rv("QA: APPROVED", sha="old"), rv("REVIEW: APPROVED")], False, [], ("QA", "REVIEW")),
        ([rv("REVIEW: APPROVED", at="2026-09-27T09:00:00Z"),
          rv("REVIEW: CHANGES REQUESTED\n1. duplicate helper", at="2026-09-27T11:00:00Z"), rv("QA: APPROVED")],
         False, [], ("QA", "REVIEW")),
        ([rv("REVIEW: CHANGES REQUESTED", at="2026-09-27T09:00:00Z"),
          rv("REVIEW: APPROVED", at="2026-09-27T11:00:00Z"), rv("QA: APPROVED")], False, [], ("QA", "REVIEW")),
        ([rv("QA: APPROVED (conditional on CI)\nwait for e2e"), rv("REVIEW: APPROVED")], False, [], ("QA", "REVIEW")),
        ([dict(rv("QA: APPROVED"), state="PENDING"), rv("REVIEW: APPROVED")], False, [], ("QA", "REVIEW")),
        ([dict(rv("QA: APPROVED"), state="DISMISSED"), dict(rv("REVIEW: APPROVED"), state="APPROVED")], False, [],
         ("QA", "REVIEW")),
        ([dict(rv("QA: APPROVED"), user={"login": "owner"}), dict(rv("REVIEW: APPROVED"), user={"login": "team-bot"})],
         False, ["team-bot"], ("QA", "REVIEW")),
        ([dict(rv("QA: APPROVED"), user=team), dict(rv("REVIEW: APPROVED"), user=owner),
          dict(rv("QA: APPROVED"), user={"login": BOT})], False, [BOT], ("QA", "REVIEW")),
        ([dict(rv("QA: APPROVED"), user={"login": "ACME-Review[bot]"})], False, [BOT], ("QA",)),
        ([dict(rv("QA: APPROVED"), user=None)], False, [BOT], ("QA",)),
        ([rv("QA: APPROVED")], False, [], ["QA"]),
        ([], True, [], []),
        ([rv("SECURITY: APPROVED"), rv("QA: APPROVED")], True, [], ["SECURITY", "QA"]),
        ([rv("SECURITY: APPROVED")], False, [], ["SECURITY"]),
        ([rv("QA: APPROVED", at=None), rv("QA: CHANGES REQUESTED", at="2026-01-01T00:00:00Z")], False, [], ["QA"]),
        ([rv("QA: CHANGES REQUESTED", at="2026-09-27T10:00:00Z"), rv("QA: APPROVED", at="2026-09-27T10:00:00Z")],
         False, [], ["QA"]),
        ([rv(None), rv(""), rv("\nQA: APPROVED")], False, [], ["QA"]),
        ([rv("security: changes requested", sha="old"), rv("QA: APPROVED", sha="old")], True, [], ["QA"]),
    ]
    gate = [{"reviews": r, "head_sha": HEAD, "security_required": s, "reviewers": who, "roles": list(roles),
             "result": review.gate(r, HEAD, s, who, roles),
             "latest": review.latest_verdicts(r, HEAD, who)} for r, s, who, roles in gate_inputs]

    ci_inputs = [("dev", "stage", ["x"]), ("stage", "main", ["x"]), ("stage", "dev", ["x"]), ("main", "stage", ["x"]),
                 ("main", "dev", ["x"]), ("dev", "main", []), ("feature/7-x", "dev", []),
                 ("chore/product-team-0.4.0", "dev", [".claude/agents/qa.md"]),
                 ("chore/product-team-0.4.0", "main", [".claude/agents/qa.md"]),
                 ("chore/product-team-x", "dev", [".claude/a.md", "apps/api/src/app.ts"]),
                 ("chore/product-team-x", "dev", ["a", "b", "c", "d", ".claude/x"]),
                 ("chore/product-team-x", "dev", ["it's.ts"]), ("chore/product-team-x", "dev", []),
                 ("Dev", "stage", [])]
    ci_only_allowed = [{"head": h, "base": b, "files": f, "result": review.ci_only_allowed(h, b, f)}
                       for h, b, f in ci_inputs]

    yml_inputs = [runner_yml, 'security_paths: ["a/**", b.ts]  # x\n', "review:\n  qa: always\n", "",
                  "security_paths: []\n", "security_paths: [ ]  # none\n", "security_paths:\nteam:\n",
                  "security_paths: apps/**\n", 'security_paths: ["{a,b}/**"]\n', "security_paths: [a]\nsecurity_paths: [b]\n",
                  "security_paths:\n  - '!apps/**'\n", "security_paths:\n  - a/**\n\n  # note\n  - 'b/**'  # why\nteam:\n  - x\n",
                  "  security_paths: [a]\n", "security_paths:  ['x,y/**', \"z#1/**\"]\n", 'security_paths: ["a/**]\n',
                  "security_paths:\n  - \"a/**\n", "security_paths: [a, , b]\n", "security_paths: ['', ' ']\n",
                  "security_paths: [a] # c\n", "security_paths: [a]# c\n", "security_paths:\n  -\n  - a\n",
                  "security_paths:\n\t- tab/**\n", "security_paths_extra: [a]\n", "security_paths:\r\n  - a/**\r\n"]
    security_paths_from_text = [{"text": t, **outcome(project.security_paths_from_text, t)} for t in yml_inputs]

    ref_inputs = [("feature/tc-412-login", "Fix login (refs TC-412)",
                   "Closes #9, fixes: st-4.\nPart of geeera/team-console#609, see RFC-9457 and TC-77", False),
                  *[(h, "", "", False) for h in ("chore/product-team-0.12.0", "backmerge/stage-into-dev",
                                                 "feature/tc-0-x", "feature/abcdef-1-x", "main", "")],
                  ("fix/412_typo", "Closes TC-1", "", True),
                  *[(h, "", "", False) for h in ("Feature/TC-412-x", "FIX/tc-412", "feature/Tc‑412-x",
                                                 "feature/412", "feature/#412-x", "feature/tc-412")],
                  *[("", "", b, False) for b in ("Closes **TC-412**", "Closes `TC-412`",
                                                 "Closes [TC-412](https://c.example/p/tc/t/412)", "Closes TC‑412",
                                                 "Closes TC–412.", "**Closes** _TC-412_", "Closes: <TC-412>")],
                  ("", "Closes TC-1, TC-2", "Fixes TC-3 TC-4 and #5 & TC-6; then TC-7", False),
                  ("feature/csv-export", "", "Implements TC-412", False),
                  ("", "Closes https://c.example/p/tc/t/412",
                   "Closes https://c.example/p/tc/t/412\nFixes geeera/team-console#412\nFixes the typo\nCloses TC-1",
                   False),
                  ("feature/tc-412-x", "Closes TC-412", "Resolved TC-412 and tc-412", False),
                  # A bare number in the title or body is prose (team-console#1466, plugin #68); the branch keeps it.
                  ("chore/tidy", "This fixes 2 bugs", "Refs 3 and 4 tests\nCloses: 412", False),
                  ("", "", "Fixes #9 and 2 bugs, closes TC-4 and 5 more", False),
                  ("fix/412-typo", "fixes 2 bugs", "", False),
                  # Text in an HTML comment counts like any other (team-console#1466): it can only demand more.
                  ("", "", "<!-- Closes #9 -->", False),
                  ("", "", "`<!--` Closes #9, fixes 2 bugs\n<!-- fixes TC-4, 5 -->", False)]
    item_refs = [{"head": h, "title": t, "body": b, "branch_only": o,
                  "result": review.item_refs(h, t, b, branch_only=o)} for h, t, b, o in ref_inputs]
    names_item = [{"refs": r, "key": k, "result": review.names_item(r, k)} for r, k in (
        (["412"], "TC-412"), (["TC-1", "TC-412"], "TC-412"), (["ST-412"], "TC-412"), (["ST-412"], "412"),
        (["TC-41"], "TC-412"), ([], "TC-412"), (["412"], "412"))]
    item_ref = [{"raw": x, "result": review.item_ref(x)} for x in
                ("tc-7", "#7", "7", "TC-07", "x y", "TOOLONG-1", " tc-9 ", "##7", "0", "1234567890", "123456789")]

    return {"security_reasons": security_reasons, "glob_regex": glob_regex, "code_changes": code_changes,
            "default_code_paths": list(project.DEFAULT_CODE_PATHS), "pr_files_limit": review.PR_FILES_LIMIT,
            "required_verdicts": required_verdicts, "policy_from_gates": policy_from_gates, "verdict": verdict,
            "gate": gate, "ci_only_allowed": ci_only_allowed, "security_paths_from_text": security_paths_from_text,
            "item_refs": item_refs, "names_item": names_item, "item_ref": item_ref}


def unedited(reviews):
    """GitHub's GraphQL answer to `pr gate`'s review edit-history read: every review as it was posted."""
    nodes = [{"fullDatabaseId": str(r["id"]), "url": None, "state": r.get("state", "COMMENTED"),
              "submittedAt": r.get("submitted_at"), "author": {"__typename": "Bot", "login": BOT[:-len("[bot]")]},
              "lastEditedAt": None, "includesCreatedEdit": False, "userContentEdits": {"totalCount": 0}}
             for r in reviews]
    return {"repository": {"pullRequest": {"reviews": {"pageInfo": {"hasNextPage": False, "endCursor": None},
                                                       "nodes": nodes}}}}


def load_pr(scripts: Path):
    loader = importlib.machinery.SourceFileLoader("pt_pr", str(scripts / "pr"))
    spec = importlib.util.spec_from_loader("pt_pr", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


# The keys of `pr gate` the console's GateDto carries (architect note on #446, §3). `reviewers`, `warning` and
# `team_config` describe the GitHub-era reviewer identities and are not part of the console gate.
GATE_KEYS = ("passed", "required", "verdicts", "missing", "why", "policy", "ci", "base", "head_sha",
             "security_reasons")
CI_PASS = {"state": "pass", "failing": [], "pending": [], "passing": ["build"]}


def pr_gate_cases(pr, gh, console, teamconfig) -> list:
    repo = "geeera/fixture-product"
    base_gates = {"qa": "always", "reviewer": "code", "code_paths": ["apps/**", "libs/**"], "max_rework_rounds": 1}
    scenarios = [
        {"name": "approved by both, no security", "files": ["apps/web/page.ts"], "items": [{"labels": []}],
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED")]},
        {"name": "ci pending blocks first", "files": ["apps/web/page.ts"], "items": [{"labels": []}],
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED")],
         "ci": {"state": "pending", "failing": [], "pending": ["e2e"], "passing": ["build"]}},
        {"name": "ci failing and a verdict missing", "files": ["apps/web/page.ts"], "items": [{"labels": []}],
         "reviews": [rv("QA: APPROVED")],
         "ci": {"state": "fail", "failing": ["lint"], "pending": [], "passing": []}},
        {"name": "docs only: reviewer not required", "files": ["docs/a.md"], "items": [{"labels": ["docs"]}],
         "reviews": [rv("QA: APPROVED")]},
        {"name": "security item label", "files": ["apps/web/page.ts"],
         "items": [{"labels": ["kind:feature"]}, {"labels": ["security"]}],
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED")]},
        {"name": "no linked item makes security required", "files": ["apps/web/page.ts"], "items": [],
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED"), rv("SECURITY: APPROVED")]},
        {"name": "security approved an older commit", "files": ["apps/api/src/auth/login.ts"],
         "items": [{"labels": []}],
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED"), rv("SECURITY: APPROVED", sha="old")]},
        {"name": "project security path on the base branch", "files": ["apps/runner/templates/workflow.yml"],
         "items": [{"labels": []}], "base_yml": "security_paths:\n  - apps/runner/templates/**\n",
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED")]},
        {"name": "unreadable security_paths fails closed", "files": ["docs/a.md"], "items": [{"labels": []}],
         "base_yml": "security_paths: apps/**\n", "reviews": [rv("QA: APPROVED")]},
        {"name": "more than ten reasons are clipped", "files": [f"apps/api/src/auth/{i}.ts" for i in range(12)],
         "items": [{"labels": ["security"]}], "reviews": []},
        {"name": "changes requested after an approval", "files": ["apps/x.ts"], "items": [{"labels": []}],
         "reviews": [rv("REVIEW: APPROVED", at="2026-09-27T09:00:00Z"), rv("QA: APPROVED"),
                     rv("REVIEW: CHANGES REQUESTED\n1. x", at="2026-09-27T11:00:00Z")]},
        {"name": "qa never, reviewer always", "files": ["README.md"], "items": [{"labels": []}],
         "gates": {"qa": "never", "reviewer": "always", "code_paths": ["apps/**"], "max_rework_rounds": 2},
         "reviews": [rv("REVIEW: APPROVED")]},
        {"name": "beyond the file listing counts as code", "files": ["docs/a.md"] * 3000, "items": [{"labels": []}],
         "reviews": [rv("QA: APPROVED")]},
        {"name": "unsupported glob in the console's gates refuses", "files": ["apps/x.ts"], "items": [{"labels": []}],
         "gates": {"qa": "always", "reviewer": "code", "code_paths": ["apps/{a,b}/**"], "max_rework_rounds": 1},
         "reviews": [rv("QA: APPROVED"), rv("REVIEW: APPROVED")]},
    ]

    def not_cut_over(_pr):
        raise console.ConsoleError("no console gate", status=409, type=console.NOT_CUT_OVER)

    cases = []
    for s in scenarios:
        gates = s.get("gates", base_gates)
        view = {"revision": 9, "gates": gates}
        pr_info = {"number": 57, "base": "dev", "head": "feature/tc-412-x", "head_sha": HEAD,
                   "head_repo": repo}
        pr.view = lambda _repo, _n, info=pr_info: dict(info)
        pr.base_project_text = lambda _repo, _base, text=s.get("base_yml", ""): text
        pr.changed_files = lambda _repo, _n, files=s["files"]: list(files)
        pr.ci = lambda _repo, _sha, ci=s.get("ci", CI_PASS): dict(ci)
        gh.api = lambda _path: {"labels": []}
        gh.api_list = lambda _path, reviews=s["reviews"]: list(reviews)
        gh.app_mode = lambda: False
        gh.review_login = lambda: BOT
        gh.acts_as_owner = lambda _repo: False
        console.pr_gate = not_cut_over  # no console shadow: the GitHub-era gate is what the port mirrors
        console.pr_items = lambda _n, items=s["items"]: {"provider": "github", "repo": repo, "items": items}
        teamconfig.in_job = lambda environ=None: True
        teamconfig.load = lambda view=view: view
        teamconfig.drift = lambda _view, _settings: []
        teamconfig.summary = lambda _view, _drift: {}
        # Ids let the edit history name each review; every one is as it was posted, so the verdicts count as before.
        reviews = [dict(r, id=i + 1, user={"login": BOT}) for i, r in enumerate(s["reviews"])]
        gh.api_list = lambda _path, reviews=reviews: list(reviews)
        gh.graphql = lambda _query, _variables, reviews=reviews: unedited(reviews)
        result = pr.gate(repo, 57)
        cases.append({
            "name": s["name"], "input": {"number": 57, "base": "dev", "head_sha": HEAD, "gates": gates,
                                         "revision": 9, "files": runs(s["files"]), "items": s["items"],
                                         "base_yml": s.get("base_yml", ""), "reviews": reviews,
                                         "ci": s.get("ci", CI_PASS)},
            "output": {k: result[k] for k in GATE_KEYS if k in result},
        })
    return cases


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--plugin", required=True, type=Path, help="a product-team-plugin checkout at one commit")
    args = parser.parse_args()
    plugin = args.plugin.resolve()
    scripts = plugin / "scripts"
    for name in [k for k in os.environ if k.startswith(("TC_", "GH_", "GITHUB_", "PT_"))]:
        del os.environ[name]  # the stubs below are the only GitHub and console this script may reach
    sys.path.insert(0, str(scripts))
    from ptlib import console, gh, project, review, teamconfig  # noqa: E402

    def no_network(*_args, **_kwargs):
        raise AssertionError("fixture generation reached a real GitHub or console call")

    gh._run_gh_auth_token = no_network
    console.request = no_network
    origin = source(plugin)
    note = "Generated by libs/worker/gate/fixtures/generate.py from the plugin commit below; do not edit by hand."
    review_doc = {"note": note, "source": origin, **review_cases(review, project, teamconfig)}
    pr = load_pr(scripts)
    gate_doc = {"note": note, "source": origin, "keys": list(GATE_KEYS), "cases": pr_gate_cases(pr, gh, console,
                                                                                                 teamconfig)}
    for name, doc in (("review.json", review_doc), ("pr-gate.json", gate_doc)):
        (OUT / name).write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"wrote {name}")


if __name__ == "__main__":
    main()
