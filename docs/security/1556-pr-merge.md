# Technical design and threat model — PR page and owner merge (#1556)

Status: proposed; nothing here is built. UX: `docs/design/ux/1556-pr-page.md`. Extends ADR 0003, 0006, 0008 and 0016. It changes
one row of ADR 0013's permission table (who merges), which needs the owner's answer to Q1; the ADR is amended with slice 3a.

## 1. One judgement for both trackers

`judge()` replaces the body of today's gate read and keeps `composeGate` underneath. The page and the merge both use it.

| Input | Console tracker | GitHub tracker (new) |
| --- | --- | --- |
| Policy | team config in D1 | `project.yml` at the base branch's commit, never the PR's own copy |
| Trusted reviewers | signed verdict rows | `team.reviewer_logins` of that file, GitHub App bots only, never the console's own app or the PR's author; none left = refuse |
| Verdicts | newest row per role | submitted reviews on the exact head; a dismissed review counts as changes requested; up to 3 pages, more = refuse; a verdict counts only as it was posted (edit history read through GraphQL; none counts up to a counted review that is not, none at all when it cannot be read) |
| Labels and links | linked items | the PR's labels and the team app's link records (the recorder is known to the server), never the title, body or branch name; anything edited, missing or unknown = SECURITY required |
| Changed files | first 100, a longer list = SECURITY required | the same |
| CI | check runs, commit statuses and Actions check suites of the head, up to 3 pages; none, unfinished or unread = not passed | the same |

- Golden fixtures run the same inputs through the console and the plugin's `pr gate`. A difference is allowed only when it is on a
  reviewed list and makes the console stricter. The console has no path that skips verdicts.
- A base `project.yml` that says `tracker: console` makes the GitHub-tracker judgement refuse.
- Whatever cannot be read is «не удалось проверить», never ready.
- The answer gains `mergeable`, `draft`, `judged_at`, machine codes for every reason, and `merge_blockers`
  (`off`, `no-permission`, `hold`, `in-flight`, `paused`, `on-github`), so the page explains itself before the click and never parses English.
- Page reads may be 60 s old, keyed by project, PR, head and base. A merge never uses that cache.

## 2. Merge route

`POST /api/v1/projects/:slug/prs/:number/merge {expectedHeadSha, expectedBase}` with an `Idempotency-Key`; `GET` on the same path
answers the last attempt. 200 merged, 202 being checked, otherwise a problem with a fixed code. Nothing about method or text comes
from the client.

**Where it is on.** Two switches, both off by default: a reviewed variable per environment (`ALLOW_CONSOLE_MERGE`, plus an operator
stop that needs no deploy), and a per-project `merge_base`, the one branch the console may merge into, which only the account owner
sets (audited). It is never taken from the PR, `project.yml` or the default branch, because on many projects the default branch is
production.

**Order**, nothing written at GitHub before step 7:

1. Signed-in account owner in a browser; same origin; JSON. Another account's project is 404.
2. Both switches on.
3. Idempotency key; the same key and body replay the stored answer.
4. One attempt per (repository id, PR) at a time, held by a unique index; a second one is 409.
5. Live read by repository id: open, not a draft, not a fork, no conflict, head and base exactly as the owner saw them, base =
   `merge_base`, base not changed since the oldest counted review or in the last 10 minutes, the whole file list read, no change
   under `.github/workflows/` (those are merged on GitHub). Then the judgement, live, and the owner hold once #1322 has it.
6. Audit `pr.merge-attempted` with head, base, base commit, counted review ids, CI summary and key hash. If it cannot be written, stop.
7. Check that the installation belongs to the project's own account and has accepted the permissions, and both switches again. Mint a
   `pr-merge` token: this repository only, the smallest permission set GitHub accepts (proven in 3a), never `workflows`,
   never cached or logged. Read head and base again. Send one squash merge pinned to the head. Revoke the token in every case.
8. Read again and record the outcome.

The commit title is the PR title cleaned to one plain line of at most 200 characters plus `(#N)`; the message is a non-empty server constant.
What landed is compared with what was sent.

**Outcomes.** `merged`; `failed` (GitHub clearly refused); `unknown` (any error or timeout once the merge was sent). `unknown` never
sends a second merge: a live read or the signed webhook settles it, and a PR still open after 2 minutes is `failed`. A worker that
dies mid-way becomes `unknown` after 60 s. If a merge ever lands on another branch than `merge_base`, the owner is alerted and
console merges on the account pause until the owner acknowledges that incident.

**Token.** The console app's, not the owner's: an owner's token may be allowed past branch rules that must hold here.

## 3. Threats

| # | Threat | Mitigation | Residual |
| - | ------ | ---------- | -------- |
| M1 | Someone other than the owner merges | Only a `user` session with role `owner` of the project's account. Members, approvers, jobs, runners, service tokens and chat confirmations are refused before any GitHub read | Low: a stolen owner session could merge a PR that is already green; a fresh sign-in is a follow-up |
| M2 | Forged request from another site or link | Same-origin and JSON checks; the page cannot be framed; no URL, query or chat link starts a merge | Low |
| M3 | A commit nobody reviewed is merged | Head compared at the judgement and just before the merge, and GitHub itself refuses another head | None |
| M4 | The target branch is switched during the merge | Read again just before, recent changes refuse, checked after, alert and pause | Medium until #1371 adds a per-branch gate status at GitHub: about one second |
| M5 | The merge reaches production | One owner-set branch per project, off by default; promotions out of scope | Low |
| M6 | Reviews are forged or edited | Section 1: trusted bots only, exact head, full history or refuse | Low |
| M7 | Missing, skipped or unfinished CI counts as green | Section 1; GitHub's own required checks still apply | Low |
| M8 | Double tap, two tabs, replay, crash | Key, one attempt at a time, `unknown` never retried | None |
| M9 | The token leaks or is reused | Per click, one repository, private-field class, revoked, kinds pinned to modules by a spec | Low |
| M10 | The app can do more once GitHub access is granted | Dev only; read tokens stay read-only; both switches; #1371 adds rules on GitHub's side | Medium: whoever controls the app's key could use that access on every repository the app is installed on |
| M11 | PR text misleads or reaches the commit | Author's text is plain, capped at 1,000 characters, labelled, away from the button, never an input to the judgement or commit | Medium: words can be false |
| M12 | Hostile images or video | Through the API only, type by content from a closed list, never SVG/HTML/PDF inline, `nosniff`, `default-src 'none'; sandbox`, only `<img>` and `<video>`, no autoplay, caps, bound to the head, captioned as made by the PR's own code | Low: a picture can show anything, so it never affects readiness |
| M13 | CI that runs PR code reaches stored files | CI holds no storage credential: a separate upload job sends bytes through the API with a write-once grant for that PR and head; fork PRs get none; never mixed with #1555's private files | Low |
| M14 | No trace | Audit rows for attempted, merged, failed, unknown, settled, unexpected branch: ids and enums only | Low |

## 4. Proof per slice

- **1**: fixtures for untrusted, human, author and own-app reviews; dismissed, stale and too many reviews; edited links and labels;
  a PR that edits its own policy; failing status, queued suite, no checks, unread page. Each is not ready. Golden equality.
- **2**: markup, links, bidi characters, over-long text and a cut emoji show as plain text; the merge module never reads the body.
- **3a**: identity matrix with no GitHub call before a refusal; each switch off; one case per refusal in step 5; call order on a fake
  GitHub; same key twice and two keys; timeout after sending; dead worker; wrong branch; hostile titles; an audit row per outcome.
  On a throwaway repository: the smallest permission set.
- **3b**: double tap sends one request; a new head removes the button; a link with a query sends nothing.
- **4, 5**: #1555's serving suite; foreign, fork and repeated uploads refused; slice 5 gets its own note before code.
