#!/usr/bin/env python3
"""Golden fixture of the GitHub-tracker judgement (team-console#1556), produced by the product-team plugin itself.

The console judges a project still on GitHub Issues as the plugin's `pr gate` does outside a console job
(`github_gate` in `scripts/pr`): project.yml on the base branch, reviews from GitHub with their edit history read
through GraphQL after them (a verdict counts only as it was posted), the team app's link records read through REST
only, CI from check runs, statuses and suites. This script runs that real `pr gate` with GitHub
stubbed, one entry per scenario, from a plugin checkout named on the command line:

    git clone https://github.com/geeera/product-team-plugin /tmp/ptp && git -C /tmp/ptp checkout <commit>
    python3 -I libs/worker/gate/fixtures/generate_github.py --plugin /tmp/ptp
    npx prettier --write libs/worker/gate/fixtures/pr-gate-github.json   # the workspace's format check covers it

pr-gate-github.json — `input` is what GitHub answered, `output` the keys of `pr gate` the console's GateDto carries.
`review_history` is GitHub's answer to the reviews' edit-history query: its `nodes`, or the `error` the query failed
with. Every review is as it was posted unless a scenario says otherwise.
A scenario with `diverges` is one where the console is deliberately stricter than the plugin (golden-github.spec.ts
holds the list and checks the console never passes there unless the plugin does); every other one must agree.

Like generate.py it records `source.commit` and a SHA-256 of every plugin file it was produced from. It never
touches review.json or pr-gate.json.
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
           "scripts/ptlib/provenance.py", "scripts/ptlib/checks.py")
REPO = "geeera/fixture-product"
NUMBER = 57
HEAD = "a" * 40
OLD = "b" * 40
AT = "2026-12-20T10:00:00Z"
BOT = "acme-review[bot]"
RECORDER = "acme-team[bot]"
CONFIG = f"team:\n  reviewer_logins: [{BOT}]\n"
# The console reads the link records through REST only; its port uses this text where the plugin names GraphQL's
# error for them. The reviews' edit history is the one GraphQL read both make.
NO_GRAPHQL = "the console reads the link records through REST only"
# What tells the reviews' edit-history query apart from the link records' GraphQL reads.
REVIEWS_QUERY_MARK = "reviews(first: 100"
GATE_KEYS = ("passed", "required", "verdicts", "missing", "why", "policy", "ci", "base", "head_sha",
             "security_reasons")


def source(plugin: Path) -> dict:
    commit = subprocess.run(["git", "-C", str(plugin), "rev-parse", "HEAD"], capture_output=True, text=True,
                            check=True).stdout.strip()
    dirty = subprocess.run(["git", "-C", str(plugin), "status", "--porcelain", "--", *SOURCES], capture_output=True,
                           text=True, check=True).stdout.strip()
    if dirty:
        sys.exit(f"the plugin checkout has local changes to {', '.join(SOURCES)}: fixtures must name a commit")
    return {"repo": "geeera/product-team-plugin", "commit": commit,
            "sha256": {name: hashlib.sha256((plugin / name).read_bytes()).hexdigest() for name in SOURCES}}


def runs(values: list):
    """Long lists as [value, count] runs, so the fixture stays reviewable."""
    if len(values) <= 50:
        return values
    out: list = []
    for value in values:
        if out and out[-1][0] == value:
            out[-1][1] += 1
        else:
            out.append([value, 1])
    return {"runs": out}


_review_ids = iter(range(1, 1_000_000))


def rv(body, sha=HEAD, at=AT, login=BOT, kind="Bot", state="COMMENTED", review_id=None):
    return {"id": review_id if review_id is not None else next(_review_ids), "body": body, "commit_id": sha,
            "submitted_at": at, "state": state, "user": {"login": login, "type": kind}}


def node(review, edited=False, **changes):
    """A review as GitHub's GraphQL lists it in the edit-history query: an app's bot is `slug`, not `slug[bot]`."""
    login, kind = review["user"]["login"], review["user"]["type"]
    bot = kind == "Bot" and login.endswith("[bot]")
    return dict({"fullDatabaseId": str(review["id"]), "url": None, "state": review["state"],
                 "submittedAt": review["submitted_at"],
                 "author": {"__typename": "Bot" if kind == "Bot" else "User",
                            "login": login[:-len("[bot]")] if bot else login},
                 "lastEditedAt": "2026-12-20T12:00:00Z" if edited else None, "includesCreatedEdit": False,
                 "userContentEdits": {"totalCount": 1 if edited else 0}}, **changes)


def history(reviews, edited=(), drop=(), extra=(), error=None):
    """GitHub's answer to the edit-history query for `reviews`: ids in `edited` edited, in `drop` missing."""
    if error is not None:
        return {"error": error}
    return {"nodes": [node(r, r["id"] in edited) for r in reviews if r["id"] not in drop] + list(extra)}


def record(item, edited=False, login=RECORDER):
    return {"id": 9000 + item, "body": f"<!-- product-team:pr-link #{item} -->\nLinked to #{item} by `pr link-pr`.",
            "created_at": AT, "updated_at": "2026-12-21T10:00:00Z" if edited else AT,
            "user": {"login": login, "type": "Bot"}}


def run(name, status="completed", conclusion="success"):
    return {"name": name, "status": status, "conclusion": conclusion}


BOTH = [rv("QA: APPROVED"), rv("REVIEW: APPROVED")]
GREEN = {"runs": [run("build")], "statuses": [], "suites": []}
REVIEW_CODE = "review:\n  qa: always\n  reviewer: code\n  code_paths: [apps/**, libs/**]\n"


def scenarios() -> list:
    base = {"config": CONFIG, "files": ["apps/web/page.ts"], "title": "Fix the login page", "body": "",
            "head": "fix/412-login", "author": "dev-person", "labels": [], "comments": [record(412)], "events": {},
            "issues": {412: {"labels": []}}, "reviews": BOTH, "ci": GREEN, "recorder": RECORDER}

    def s(name, diverges=None, history_of=None, **changes):
        scenario = dict(base, name=name, diverges=diverges, **changes)
        scenario["history"] = (history_of or history)(scenario["reviews"])
        return scenario

    # A verdict counts only as it was posted: reviews whose edit history says otherwise.
    early_qa, late_review = rv("QA: APPROVED", at="2026-12-20T09:00:00Z"), rv("REVIEW: APPROVED")
    edited_review = rv("REVIEW: APPROVED", at="2026-12-20T09:30:00Z")
    reposted = [rv("QA: APPROVED", at="2026-12-20T09:00:00Z"), edited_review,
                rv("QA: APPROVED", at="2026-12-20T10:00:00Z"), rv("REVIEW: APPROVED", at="2026-12-20T10:30:00Z")]
    same_second = [rv("QA: APPROVED"), rv("REVIEW: CHANGES REQUESTED"), rv("REVIEW: APPROVED", review_id=900_001)]
    outsider = rv("QA: CHANGES REQUESTED", at="2026-12-20T11:00:00Z", login="dev-lead", kind="User")
    graphql_only = node(rv("REVIEW: CHANGES REQUESTED", at="2026-12-20T11:00:00Z"), True, fullDatabaseId=None)

    return [
        s("approved by both on the head, a recorded link, green CI"),
        s("ci pending blocks first", ci={"runs": [run("build"), run("e2e", "in_progress", None)], "statuses": [],
                                          "suites": []}),
        s("ci failing and a verdict missing", reviews=[rv("QA: APPROVED")],
          ci={"runs": [run("lint", conclusion="failure")], "statuses": [], "suites": []}),
        s("no check at all is CI missing", ci={"runs": [], "statuses": [], "suites": []}),
        s("a failed legacy status", ci={"runs": [run("build")], "statuses": [{"context": "deploy", "state": "failure"}],
                                        "suites": []}),
        s("an actions suite queued before its runs", ci={"runs": [], "statuses": [],
                                                         "suites": [{"id": 3, "app": {"slug": "github-actions"},
                                                                     "status": "queued"}]}),
        s("docs only under a review block: reviewer not required", config=REVIEW_CODE + CONFIG, files=["docs/a.md"],
          reviews=[rv("QA: APPROVED")]),
        s("a security label on the linked issue", issues={412: {"labels": ["kind:feature", "security"]}}),
        s("a security label on the pull request", labels=["security"]),
        s("no team app: the links have no trusted source", recorder=None),
        s("an edited link record", comments=[record(412, edited=True)]),
        s("a deleted comment on the pull request", events={NUMBER: [{"event": "comment_deleted"}]}),
        s("a removed security label in the linked issue's history",
          events={412: [{"event": "labeled", "label": {"name": "security"}},
                        {"event": "unlabeled", "label": {"name": "security"}}]}),
        s("a record by someone else is no link", comments=[record(412, login="someone-else[bot]")]),
        s("the head branch names an issue no record covers", head="fix/413-login"),
        s("the body names an issue no record covers", body="Closes #99", issues={412: {"labels": []},
                                                                               99: {"labels": []}}),
        s("the body naming a pull request demands no record", body="Closes #98",
          issues={412: {"labels": []}, 98: {"labels": [], "pull_request": {}}}),
        s("no link record at all", head="chore/tidy", comments=[]),
        s("a pull request the team app opened", author=RECORDER),
        s("a project security path on the base", config=CONFIG + "security_paths:\n  - apps/runner/templates/**\n",
          files=["apps/runner/templates/workflow.yml"]),
        s("a sensitive path needs a current security approval", files=["apps/api/src/auth/login.ts"],
          reviews=BOTH + [rv("SECURITY: APPROVED", sha=OLD)]),
        s("changes requested after an approval",
          reviews=[rv("REVIEW: APPROVED", at="2026-12-20T09:00:00Z"), rv("QA: APPROVED"),
                   rv("REVIEW: CHANGES REQUESTED\n1. x", at="2026-12-20T11:00:00Z")]),
        s("same second, ordered by id", reviews=[rv("QA: APPROVED"), rv("REVIEW: CHANGES REQUESTED"),
                                                 rv("REVIEW: APPROVED", review_id=900_000)]),
        s("a pending review does not count", reviews=[rv("QA: APPROVED"), rv("REVIEW: APPROVED", state="PENDING")]),
        s("an approval of an older commit", reviews=[rv("QA: APPROVED"), rv("REVIEW: APPROVED", sha=OLD)]),
        s("a branch operation still needs its verdicts", head="chore/product-team-0.16.0",
          files=[".claude/agents/qa.md"], reviews=[]),
        s("tracker: console refuses", config=CONFIG + "tracker: console\n"),
        s("an invalid review block refuses", config="review:\n  qa: sometimes\n" + CONFIG),
        s("listing the team's own bot refuses", config=f"team:\n  reviewer_logins: [{BOT}, {RECORDER}]\n"),
        s("an edited review voids the verdicts up to it", reviews=[early_qa, late_review],
          history_of=lambda rows: history(rows, edited={early_qa["id"]})),
        s("a review without an edit record voids the verdicts up to it", reviews=[early_qa, late_review],
          history_of=lambda rows: history(rows, drop={late_review["id"]})),
        s("a review the history names another author for",
          history_of=lambda rows: history(rows, drop={rows[1]["id"]}, extra=[
              node(rows[1], author={"__typename": "User", "login": "someone"})])),
        s("an edited review only the history lists voids every verdict before it",
          history_of=lambda rows: history(rows, extra=[graphql_only])),
        s("an edit history that cannot be read counts no verdict",
          history_of=lambda rows: history(rows, error="HTTP 502: Bad Gateway")),
        s("an edited review by a login that does not count blocks nothing", reviews=BOTH + [outsider],
          history_of=lambda rows: history(rows, edited={outsider["id"]})),
        s("verdicts posted again after an edited review count", reviews=reposted,
          history_of=lambda rows: history(rows, edited={edited_review["id"]})),
        s("a verdict of the same second as an edited review does not count", reviews=same_second,
          history_of=lambda rows: history(rows, edited={same_second[1]["id"]})),
        # Deliberately stricter: the console never passes where the plugin does not, and refuses or requires more.
        s("no reviewer listed", diverges="empty-reviewer-list", config=""),
        s("a dismissed verdict counts as changes requested", diverges="dismissed-verdict",
          reviews=BOTH + [rv("REVIEW: APPROVED", state="DISMISSED", at="2026-12-20T11:00:00Z")]),
        s("more than 100 changed files", diverges="files-beyond-first-page", files=["docs/a.md"] * 150,
          reviews=[rv("QA: APPROVED")]),
        s("more than three pages of reviews", diverges="more-than-three-pages",
          reviews=[rv("QA: APPROVED", review_id=1)] * 301 + [rv("REVIEW: APPROVED", review_id=2)]),
        s("more than three pages of check runs", diverges="more-than-three-pages",
          ci={"runs": [run("build")] * 301, "statuses": [], "suites": []}),
        s("a listed human's review", diverges="reviewer-identity", config=f"team:\n  reviewer_logins: [{BOT}, dev-lead]\n",
          reviews=[rv("QA: APPROVED"), rv("REVIEW: APPROVED", login="dev-lead", kind="User")]),
        s("a listed bot login typed User", diverges="reviewer-identity",
          reviews=[rv("QA: APPROVED"), rv("REVIEW: APPROVED", kind="User")]),
        s("an unreadable security_paths refuses", diverges="security-paths-unreadable",
          config=CONFIG + "security_paths: apps/**\n"),
    ]


def load_pr(scripts: Path):
    loader = importlib.machinery.SourceFileLoader("pt_pr", str(scripts / "pr"))
    spec = importlib.util.spec_from_loader("pt_pr", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def cases(pr, gh, teamconfig) -> list:
    out = []
    for sc in scenarios():
        pull = {"number": NUMBER, "title": sc["title"], "body": sc["body"], "html_url": "https://x/57",
                "state": "open", "merged": False, "draft": False, "base": {"ref": "dev"},
                "head": {"ref": sc["head"], "sha": HEAD, "repo": {"full_name": REPO}},
                "user": {"login": sc["author"]}, "labels": [{"name": n} for n in sc["labels"]], "mergeable": True}
        issues = {int(k): v for k, v in sc["issues"].items()}
        events = {int(k): v for k, v in sc["events"].items()}

        def api(path, *_rest, pull=pull, issues=issues):
            if path == f"repos/{REPO}/pulls/{NUMBER}":
                return dict(pull)
            prefix = f"repos/{REPO}/issues/"
            if path.startswith(prefix) and path[len(prefix):].isdigit():
                number = int(path[len(prefix):])
                if number not in issues:
                    raise gh.GhError("HTTP 404: Not Found")
                issue = issues[number]
                body = {"number": number, "labels": [{"name": n} for n in issue["labels"]]}
                if "pull_request" in issue:
                    body["pull_request"] = issue["pull_request"]
                return body
            raise AssertionError(f"unexpected GitHub read {path}")

        def api_list(path, sc=sc, events=events):
            route = path.split("?", 1)[0]
            if route == f"repos/{REPO}/pulls/{NUMBER}/files":
                return [{"filename": f} for f in sc["files"]]
            if route == f"repos/{REPO}/pulls/{NUMBER}/reviews":
                return [dict(r) for r in sc["reviews"]]
            if route == f"repos/{REPO}/issues/{NUMBER}/comments":
                return [dict(c) for c in sc["comments"]]
            if route.startswith(f"repos/{REPO}/issues/") and route.endswith("/events"):
                return list(events.get(int(route.split("/")[-2]), []))
            if route == f"repos/{REPO}/commits/{HEAD}/check-runs":
                return list(sc["ci"]["runs"])
            if route == f"repos/{REPO}/commits/{HEAD}/statuses":
                return list(sc["ci"]["statuses"])
            if route == f"repos/{REPO}/commits/{HEAD}/check-suites":
                return list(sc["ci"]["suites"])
            raise AssertionError(f"unexpected GitHub list {path}")

        def graphql(query, _variables, answer=sc["history"]):
            if REVIEWS_QUERY_MARK not in query:
                raise gh.GraphqlUnavailable(NO_GRAPHQL)
            if "error" in answer:
                raise gh.GhError(answer["error"])
            return {"repository": {"pullRequest": {"reviews": {
                "pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": answer["nodes"]}}}}

        recorder = sc["recorder"]
        gh.api = api
        gh.api_list = api_list
        gh.graphql = graphql
        gh.app_mode = lambda recorder=recorder: recorder is not None
        gh.app_identity = lambda recorder=recorder: {"login": recorder}
        gh.token_login = lambda recorder=recorder: recorder
        gh.review_login = lambda: None
        gh.acts_as_owner = lambda _repo: False
        pr.base_project_text = lambda _repo, _base, text=sc["config"]: text
        teamconfig.in_job = lambda environ=None: False
        result = pr.gate(REPO, NUMBER)
        out.append({
            "name": sc["name"], "diverges": sc["diverges"],
            "input": {"number": NUMBER, "base": "dev", "head_sha": HEAD, "config": sc["config"],
                      "title": sc["title"], "body": sc["body"], "head": sc["head"], "author": sc["author"],
                      "labels": sc["labels"], "files": runs(sc["files"]), "comments": sc["comments"],
                      "events": {str(k): v for k, v in sc["events"].items()},
                      "issues": {str(k): v for k, v in sc["issues"].items()},
                      "reviews": runs(sc["reviews"]),
                      "review_history": sc["history"] if "error" in sc["history"] else
                      {"nodes": runs(sc["history"]["nodes"])},
                      "ci": {k: runs(v) for k, v in sc["ci"].items()}, "recorder": recorder,
                      "no_recorder_why": None if recorder is not None else
                      "no team app is configured (PT_TEAM_APP_ID) to record or read the links"},
            "output": {k: result[k] for k in GATE_KEYS if k in result},
        })
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--plugin", required=True, type=Path, help="a product-team-plugin checkout at one commit")
    args = parser.parse_args()
    plugin = args.plugin.resolve()
    scripts = plugin / "scripts"
    for name in [k for k in os.environ if k.startswith(("TC_", "GH_", "GITHUB_", "PT_"))]:
        del os.environ[name]  # the stubs below are the only GitHub and console this script may reach
    sys.path.insert(0, str(scripts))
    from ptlib import console, gh, teamconfig  # noqa: E402

    def no_network(*_args, **_kwargs):
        raise AssertionError("fixture generation reached a real GitHub or console call")

    gh._run_gh_auth_token = no_network
    console.request = no_network
    origin = source(plugin)
    pr = load_pr(scripts)
    doc = {"note": "Generated by libs/worker/gate/fixtures/generate_github.py from the plugin commit below; do not "
                   "edit by hand.",
           "source": origin, "keys": list(GATE_KEYS), "cases": cases(pr, gh, teamconfig)}
    (OUT / "pr-gate-github.json").write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("wrote pr-gate-github.json")


if __name__ == "__main__":
    main()
