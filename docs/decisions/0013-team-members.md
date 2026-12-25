# 0013 — Team members: sign-in, roles, member-owned runners and PM assignment

Status: accepted (owner decisions: `/approve` on #1328, 2026-12-09 — the nine locked points of the design
interview, quoted in "Owner decisions" below — together with the owner's clarification of the same day on #1328
that a member contributes **their own runner**, not manual work. Everything below that is not one of those nine
decisions is a team decision under `reference/decision-policy.md`, reversible with `/reject why`; the named
constants are listed in "Constants"). Date: 2026-12-09. First deliverable of #1328 (issue #1329). Amends
[ADR 0008](0008-multi-tenant-console.md) decision 3 (sign-in), the Cloudflare Access retirement in its decisions 3
and 11, the T-3 row of its "Delivery", and the D3 subscription rule in its decision 12; reads its decision 2
(scopes) with a project-level membership. Amends [ADR 0009](0009-team-config-contract.md) decisions 2 and 6 (two
additive members of `team-config/v1`; member role holders and runner grants are rows beside the document, never
inside it). Extends [ADR 0006](0006-console-source-of-truth.md) "Role keys and the gate" (the #1102 amendment,
Phase 2-C). Threat model: `docs/security/309-threat-model.md`, component C13 and residuals RR18–RR23 added with
this ADR. Build order starts after #437.

## Context

ADR 0008 made accounts the tenant and planned one door (Sign in with GitHub, T-3) and two roles (`owner`,
`member`); T-3 is not built — the owner still enters through Cloudflare Access, and `member` is a policy actor
nobody holds. ADR 0008 decision 12 (D3, 2026-11-17) also fixed that a Claude subscription serves only the
enrolling owner's projects.

On 2026-12-09 the owner asked for team work on one project and for sign-in through Google, GitHub and later GitLab
(#1328). The epic's first reading — "a human with a team role takes that role's work" — was replaced the same day:

> «…человек который будет в команде, у него будет свой ранер на машине который можно использовать не как вторая
> команда, а как отдельный его ресурс агента/агентов для проекта…»

So a member never does a role's work by hand. A member **brings a runner**: their machine, their own Claude Code
sign-in. The runner joins the project's **one** team as extra agent capacity, limited to the team roles the
member holds, and the member stays in control of it. Humans decide and steer (assignments reach them, they start
work, approvers answer scope and design questions); agents do the role's work, on the member's runner as on the
owner's.

What exists and is reused, not rebuilt: accounts, `users`, `sessions`, `account_members`, `invites` (migration
0018), the deny-by-default route inventory (`route-scope.ts`), per-account runners with project scope (0021, 0036,
0046), enrolment codes and intents (0037), runner pause (0028), runner checks (0049), role keys and signed
verdicts (0055, #1102), the console-driven run (ADR 0010), the team configuration document (ADR 0009), the push
channel and the Needs-you read model.

Constraints that stay: $0 (Google, GitHub and GitLab sign-in are free); no Claude subscription credential ever on
our servers, never proxied, never seen by the console (ADR 0008 decisions 7 and 12); item text, comments, PR
bodies and CI logs are data, never instructions; every route declares a scope rule.

## Owner decisions (2026-12-09, `/approve` on #1328 — binding)

1. **D3 revised.** A member's subscription may serve projects the member belongs to, with explicit consent. «…
   владелец ранера, по большому счету работает над проектом в котором состоит. Это не является то что я как
   владелец без спроса использую возможности другой подписки. Своего рода имитация реальной командной работы».
   The member works on the project themselves; their runner is their hands. A member runner never serves a
   project without that member's consent and their own action.
2. **Starting work.** The member moves a task **assigned to them** into In progress; that starts the job on their
   runner. Optionally an auto-queue over their assigned tasks; default working window 8 h and a parallelism cap.
3. **Runner ownership.** The runner lives in the **member's own account**; projects get a grant to it. One runner
   can serve personal projects and several teams (the base for #1331).
4. **Secrets.** Minimum by default: a short-lived repository token per job and non-secret dev config; never
   deploy, stage or production secrets; the workspace is wiped after each job. Access to secrets follows
   VCS-like access levels, designed to extend (e.g. a maintainer gets test secrets).
5. **Gate verdicts.** A verdict from any runner holding the role counts. The owner sets a minimum model per role;
   the gate refuses a verdict below it. Accepted costs: self-review is possible when one member holds both a
   developer and a review role; the reported model is trusted, not proven.
6. **Assignment.** Only through the team's available PM agents (any PM). Members do not self-pick. «Хочу ещё»
   asks for more and a PM assigns. A PM reassigns a task assigned but not started after N hours. PMs need presence
   and load data per member.
7. **Leaving.** Soft leave (the member's own): the current job gets up to 15 minutes, a WIP push, the runner
   detaches, the task returns to a PM with notes. Hard removal (the owner's): tokens revoked at once, unpushed work
   may be lost. Lost runner: after N minutes offline the task returns to a PM and resumes from the last push.
8. **Approver.** Decides `owner:scope` and `owner:design` questions in their projects; `owner:money`,
   `owner:legal`, `owner:access` and `owner:release` stay owner-only; decisions go to the decision log (#1327);
   the owner can reverse them.
9. **Pricing unit.** Seats (people). Runners are not limited. Working assumption for Free: owner + 1 member; final
   numbers in #1332.

Deferred, kept open by the design and not built: paid third-party capacity (#1331).

## Decisions

| # | Decision | Why | Rejected |
| - | -------- | --- | -------- |
| 1 | **A person is a `users` row; a sign-in is a `user_identities` row.** Providers: Google (OIDC), GitHub (the environment's GitHub App user-to-server OAuth, ADR 0003) and GitLab (OIDC, gitlab.com; with #309 Phase 5). Every flow is authorisation code + **PKCE (S256)** + a **single-use `state`** bound to a `__Host-tc_preauth` cookie (10 minutes) + a **`nonce`** in the ID token where the provider issues one. Identity is the provider's stable subject (`sub`, GitHub's numeric id), never a login or an email. The sign-in token is used for the subject and the verified email and then **discarded**: sign-in stores no provider token. | The owner's request; a person with three doors needs one row and three keys to it; a stable subject survives renames. | Email as identity (reassigned addresses, provider-dependent verification); a vendor (Auth0/Clerk — a free-tier ceiling for what three OAuth clients give); magic links (needs an email provider, ADR 0008 "Not yet"). |
| 2 | **Identity is separate from VCS connections.** `user_connections` (ADR 0008 decision 4) stays the sealed token pair for owner-grade VCS writes and is created only by its own explicit connect flow (`/github/connect`). Signing in with GitHub connects nothing; connecting GitHub signs nobody in; a Google-only user can connect GitHub later. | A sign-in token that silently became a write credential would widen every session into repository access. | One flow for both (the ADR 0008 decision 3 shape: sign-in through the App also yielded the connection). |
| 3 | **Sign-in is invite-only.** An unknown identity without a live invite is refused (`403 sign-in-invite-only`) and **no row is written**. Self-service account creation (ADR 0008 decision 3, "first sign-in creates an account") is switched off until the owner opens it with customers. | Owner answer 1 on #1328. | An open sign-up with an allow-list (a second list to keep). |
| 4 | **Accounts never merge on an email; a second identity is linked only from a signed-in session.** A new identity joins an existing user only through `link/start` → provider → `link/callback`, with `state` bound to that session and a sign-in no older than `STEP_UP_MAX_AGE_MINUTES`. Two users may carry the same email; the console never offers "is this you?". An email is used for exactly one thing: matching an invite, and only when the provider asserts it **verified** in that same sign-in. | The takeover path of every multi-provider product is "same email, so same person": the attacker registers the victim's address at a provider that does not verify it. | Auto-link on verified email (trusts every provider's verification equally, forever); merging two existing users (no safe automatic rule; "Not yet"). |
| 5 | **Invites are bound to an email, single-use, expiring, revocable, accepted by an explicit POST.** 256-bit token, hashed in D1, carried in the URL **fragment**; `INVITE_TTL_HOURS` (72); an invite names the access role and, per project, the access level, the approver flag and the team roles — the acceptor chooses nothing. Accepting needs a session whose identity delivered a verified email equal to the invite's. The open (unbound) invite of ADR 0008 is dropped. The last owner cannot leave or be demoted (0018 triggers, unchanged). | A leaked link alone must not be a membership; a seat is a person (decision 15). | Login-bound invites (ADR 0008: one provider only); open invites (a forwarded link is a seat). |
| 6 | **Cloudflare Access retires from `/api/*` on production before the first invite is accepted there, by a committed switch with a way back.** `AUTH_DOOR` in `wrangler.jsonc` per environment: `both` (today: session first, then the Access owner) → `session` (the Access JWT is refused outside `/api/v1/admin/*`). The owner's Access identity is linked to his user row by the existing explicit link (0042, 0044) and he signs in through a session **before** the flip. The bypass is path-scoped: the Access application covering the console and `/api/*` is kept and switched to bypass for `ACCESS_FALLBACK_DAYS` (30), while a **separate Access application on `/api/v1/admin/*` stays enforcing** (Access JWT + operator allowlist, verified by the Worker) and is never part of the bypass; the way back is the first application's policy re-enabled plus a reviewed revert of the var. Dev and stage keep Access as a perimeter in front of sign-in. | ADR 0008 tied the retirement to "the first customer"; the first member is that moment. A var committed in the repository cannot be flipped by a stolen session and survives the next deploy (the #759 reasoning). | Deleting the Access application at the flip (no way back); a runtime toggle route (a new owner-grade surface). |
| 7 | **Two kinds of role, combinable.** *Access roles* say what the person may do in the console: `owner` and `member` per account (`account_members`, unchanged), and per project an **access level** (`read` \| `write` \| `maintain`; an account owner is `owner` everywhere) plus the **`approver`** flag. *Team roles* say which agent roles the person's runner may take in that project: any subset of `MEMBER_TEAM_ROLES` = `JOB_ROLES` without `orchestrator`. A member reaches only the projects they have a `project_members` row for (ADR 0008 decision 2's user scope, narrowed for members; owners keep the whole account). Only an account owner writes roles. | The owner's answer 2 on #1328 («роли схожие с агентами… можно было бы комбинировать»); a collaborator invited to one project must not see the account's others. | Roles per account only (no per-project approver or capacity); `orchestrator` as a member role (it holds the run lock and the merge — the one role that acts for the whole team). |
| 8 | **The D3 subscription rule is replaced** by the text in "Revised D3" (owner decision 1): a subscription serves a project only when its holder belongs to that project, consented through a grant, and started the work by their own action. Nothing else of ADR 0008 decisions 7 and 12 changes: no subscription on our servers, no credential seen, stored or relayed by the console. | Owner decision 1. | — |
| 9 | **A member's runner stays in the member's own account and reaches another account's project only through a `runner_grants` row.** Every invited user gets a personal account (`accounts.kind = 'personal'`) in which they are owner and enrol runners by the existing code or intent flow, unchanged. A grant is two-sided: the **member offers** it from their own account (runner, project, roles ⊆ their team roles there, access source, caps — this POST is the consent of decision 1) and an **owner of the project's account admits** it after comparing the runner's key fingerprint and isolation backend. Either side ends it at any time, without the other. A hosted runner, backend `none` or `actions-ephemeral`, or a version below the signed minimum is never granted. | Owner decision 3; the enrolment, key and revocation machinery of 2-A/2-B/2-C is reused whole; the grant is the only new edge between two tenants, so it is the one place to audit and revoke. | Enrolling the member's runner into the owner's account (the member loses control; one machine could not serve two teams; closes #1331); a grant by one side alone (either no consent or no admission). |
| 10 | **Role keys are per grant.** A granted runner signs verdicts for project P with a key registered for (runner, grant, role) — lazily, as #1102 D2 — never with the key it uses in its own account or for another grant. Ending the grant revokes its keys in the same statement, and the 0055 insert trigger then refuses any verdict still in flight. | A key that signs for two tenants would make one tenant's revocation the other's outage, and one tenant's audit the other's data. | One role key per runner across projects (the 0021 shape; fine inside one account, wrong across two). |
| 11 | **A member runner's job carries the minimum.** A per-job repository token for that project's repository only (3b's mint; read-only for review roles; never `workflows`, `actions`, `administration`, `secrets`), the job token, and non-secret dev config. Never a deploy, stage or production secret, never `PT_*`, never the owner's connection. The runner wipes the workspace after every job. What each **access level** may ever receive is the table in "Secrets and access levels"; `maintain` is defined and receives nothing extra until a later decision gives it test secrets. | Owner decision 4. | Environment passthrough for members (the Stage A residual of ADR 0010, never widened to a second tenant). |
| 12 | **Work reaches a member only as an assignment written by a PM agent, and starts only by the member's action.** `assignments` rows are written by a `pm` job of the project alone (kind `assign`; any runner holding `pm` may run it — "any PM"). The owner, an approver and the member have no route that assigns. The member starts one (`…/assignments/:id/start`, the board's move to In progress), which enqueues the job **pinned to that member** (`jobs.for_user_id`); only a runner with that member's active grant for the role claims it. An **auto-queue** — switched on by the member, for a working window, with a parallelism cap — starts their assigned work for them and ends by itself. «Хочу ещё» is a request row a PM answers. | Owner decisions 2 and 6. Pinning makes "own action" a column the claim reads, not a convention. | Self-pick from the backlog (decision 6); a pull by any granted runner of the role (work nobody consented to start); an owner "assign" button (decision 6: only PMs). |
| 13 | **Unassigned work stays with the house.** A job with no `for_user_id` is claimed as today: by the project account's own runners under `runner_policy` (ADR 0008 decision 12), driven by the console run (ADR 0010). A granted runner never claims an unpinned job, with **one named exception, defined once in the claim fragment ("The claim")**: an `assign` job, by a runner whose grant holds `pm`, inside an auto-queue window that member opened. Such a job runs under the narrow `assign` profile ("Assignment"), never the `pm` matrix. Fairness between members is the PM's assignment, bounded by the server: `ASSIGNMENTS_OPEN_MAX_PER_MEMBER`, the member's parallelism cap, and the load data every PM reads. | The owner's team must keep running with no member online; "which runner takes a role's job" has one answer per job (pinned → that member's; unpinned → the house). | A shared pool where members' and the owner's runners race for every job (unpredictable cost for the member, violates decision 1's own action). |
| 14 | **The gate accepts a verdict from any runner holding the role, at or above the role's minimum model.** `roles.<role>.min_model` (team config, owner-only) is compared by `MODEL_RANK` with the model the runner reports; verdict payload `v: 2` carries `model` inside the signed text; the verdicts route refuses a lower one (`409 verdict-model-below-min`, nothing written) and the gate read re-judges stored rows against the current floor. The same floor is a claim-time filter for every role. **Accepted costs** (owner decision 5): self-review, and a reported model that is trusted, not proven. Mitigations that do not change the rule are in "Gate". | Owner decision 5. | Requiring a different person for review (contradicts decision 5; becomes PM guidance and a visible mark instead); attesting the model (the signature proves the runner, and nothing on a member's host can prove more). |
| 15 | **The pricing unit is a seat: one person with a membership in an account.** Counted as distinct `user_id` in `account_members` (owners included), against `entitlements.max_members`; enforced inside the invite-acceptance batch (`409 seats-exhausted`). Runners, grants and their jobs are not limited by plan. Working assumption until #1332: Free = 2 (owner + 1). | Owner decision 9; the entitlement already exists (ADR 0008 decision 6). | Counting runners or jobs (decision 9); enforcing at invite creation (a pending invite is not a person). |
| 16 | **An approver decides `scope` and `design` asks in their projects, as a recorded decision the owner can reverse.** The decision row names who decided and as what; a reversal is a new row pointing at the first, never an edit. Everything owner-only by **effect** (release go, overrides, budget, team config, members, grants, cutover) stays owner-only whatever category an ask carries. | Owner decision 8; a category is written by a job and must not be what protects money or access. | Approver as an account-wide role (decision 8 says "in their projects"); editing the decision on reversal (loses the history #1327 exists to keep). |

## Identity, sessions and invites

**Flows.** `POST /api/v1/auth/:provider/start` creates an `auth_states` row (hash of `state`, PKCE challenge,
`nonce`, `kind = sign-in | link`, the invite token's hash when the page carried one) and sets
`__Host-tc_preauth`; the provider returns to `GET /api/v1/auth/:provider/callback`, which only completes the
exchange (ADR 0008 decision 3: a GET that changes nothing on anyone's behalf). A session is created only when the
state row is unused and unexpired, the pre-auth cookie matches, the PKCE verifier holds and — for OIDC — the ID
token verifies (`iss`, `aud`, `exp`, signature against the provider's JWKS, `nonce`). The state row is consumed by
a compare-and-set, so a replayed callback is one 400 with one body. The `redirect_uri` sent to a provider is one
exact, registered constant per provider and environment (no wildcard, nothing from the request); where the user
lands after sign-in is a path chosen at `start` from a same-origin allow-list and stored with the state, never a
URL from a query; an invite token never appears in a redirect, a query string or a `Referer` — the invite page
sets `Referrer-Policy: no-referrer`, keeps the token in the fragment and memory, and sends it only in POST bodies.

| Provider | Protocol | Subject | Verified email comes from |
| -------- | -------- | ------- | ------------------------- |
| Google | OIDC, scopes `openid email` | `sub` | `email` with `email_verified = true` in the ID token |
| GitHub | the environment's GitHub App, user-to-server OAuth with PKCE | numeric user id (`GET /user`) | the primary address marked `verified` in `GET /user/emails` (owner question 1) |
| GitLab (Phase 5) | OIDC, scopes `openid email`, gitlab.com only | `sub` | `email` with `email_verified = true` |

Provider facts are re-read against the providers' documentation in the sign-in slice and recorded in
`docs/dependency-notes.md`; a provider that stops asserting verification is switched off for invite acceptance,
not trusted.

**What the callback decides.** Known identity → sign in. Unknown identity with a live invite whose email equals
the verified email → create the user, the identity and (once per user) the personal account; the invite is **not**
accepted yet. Unknown identity otherwise → `403 sign-in-invite-only`, nothing written, the same answer whether or
not some user holds that email.

**Linking.** From Settings › Профиль, signed in within `STEP_UP_MAX_AGE_MINUTES`: `link/start` binds the state to
the session; the callback attaches the identity to **that** user or answers `409 identity-taken` when another
user holds it. Unlink is refused for the last identity. No route links by email, and no screen says that another
user has the same address.

**Sessions** are ADR 0008 decision 3's, unchanged in shape: `__Host-tc_session` (`Path=/; Secure; HttpOnly;
SameSite=Lax`), opaque 256-bit id hashed in D1, `SESSION_IDLE_HOURS` (24) and `SESSION_ABSOLUTE_DAYS` (30),
rotated on every sign-in, memberships read per request and never from the cookie. New: the session records which
identity opened it and when (`auth_at`, the step-up clock); the user lists and revokes their sessions; "sign out
everywhere" revokes by user. Step-up (a fresh provider round-trip) is required for: linking or unlinking an
identity; creating **any** invite; changing an account role to or from `owner`; removing a member from an account;
writing or deleting a project membership (access level, approver flag, team roles); offering a grant; admitting a
grant.

**Invites.** An owner creates one (`email`, account role, and per project `{accessLevel, approver, teamRoles}`);
the link `…/invite#<token>` is shown once to the inviter (no email is sent; ADR 0008 "Not yet"). The page posts
the token to `POST /api/v1/invites/lookup` (account name, inviter's display name, roles; rate-limited; unknown,
expired, used and revoked are one 404), the invitee signs in, and the confirmation screen posts
`POST /api/v1/invites/accept`. The accept batch checks, in one statement set: the invite is live; the session's
identity delivered a verified email equal (case-folded) to `invites.email` in **this** session's sign-in; the
seat count is below `max_members`; then writes the membership, the `project_members` rows, the audit row, and
marks the invite used. Revocation is the owner's, any time before acceptance. Creating any invite needs step-up by the inviter.

**Access retirement** (decision 6), in order: (1) sign-in ships on dev behind the Access perimeter; (2) on
production, with `AUTH_DOOR = both`, the owner links and signs in through a session and the e2e of the security
gate passes; (3) a reviewed PR sets `AUTH_DOOR = session` on production and the owner switches the Access
application for the console and `/api/*` to bypass — the separate application on `/api/v1/admin/*` is created
first and stays enforcing (`docs/runbooks/deploy-and-rollback.md` gains the steps and their reverse); (4) after
`ACCESS_FALLBACK_DAYS` without a rollback the Access path for `/api/*` and `OWNER_EMAIL` are deleted from the
code. While rolled back, members are locked out and the owner works alone — the incident mode, stated in the
runbook.

## Roles and the permission matrix

A person's rights are the union of their rows; nothing is inherited from a team role (a team role authorises the
person's **runner**, through a grant, never the person's session).

| Capability | Owner (account) | Approver (project) | Member `maintain` | Member `write` | Member `read` |
| ---------- | --------------- | ------------------ | ----------------- | -------------- | ------------- |
| See the board, items, comments, run view, designs, PRs of the project | yes | yes | yes | yes | yes |
| See money (cost, budget), runner names, the audit log | yes | no | no | no | no |
| See team members, their roles and presence | yes | yes | yes | yes | names and roles only |
| Comment; create `proposed` items; send requests to the PM | yes | yes | yes | yes | comment only |
| Be given team roles and assignments; offer a runner grant | n/a (the house) | if `write`+ | yes | yes | no |
| Start, release, request more — own assignments only | — | own | own | own | no |
| Start/Stop a run, Run now, pause/resume the team, schedules | yes | no | no | no | no |
| Assign or reassign work | no (PM agents only) | no | no | no | no |
| Decide `scope` and `design` asks — including the two forms they take outside an ask: approving a `proposed` item (`scope`) and approving a design (`design`) | yes | yes, in their projects | no | no | no |
| Decide `money`, `legal`, `access`, `release`; release go; override a blocker; reverse a decision | yes | no | no | no | no |
| Merge | nobody by hand: the console merges after the gate, from an `orchestrate` step on a house runner | — | — | — | — |
| Team config, min models, runner policy, gate source, cutover | yes | no | no | no | no |
| Invite, change roles, remove members; admit or revoke a grant | yes | no | no | no | no |
| Secrets (see "Secrets and access levels") | all classes the console holds | as their level | `maintain` set | `write` set | none |

On dev/stage, with `ALLOW_SERVICE_TOKEN=true`, the Access service token pinned by `ACCESS_SERVICE_TOKEN_ID` counts
as the account owner for `canManageProject` (`apps/api/src/projects/lookup.ts`) — the team's own e2e perimeter,
policy since #1419. Which routes that reaches depends on how each gates the read (#1457):

- **Reaches it, amounts included** — routes that decide visibility with `canManageProject` alone, with no
  `trackerAccess` gate in front: `GET …/projects/:slug/cost` (what a task, sprint or run cost, `createProjectCostRoutes`
  in `routes/analytics.ts`, tested in `project-cost.spec.ts`); `GET …/analytics` and `…/analytics/items` (the "See
  money" row's cost metric, same file); `GET …/projects/:slug/team/status` (the budget stop's
  `spentUsd`/`budgetUsd`, `routes/team-commands.ts`); `GET /api/v1/needs-you` (the same per-project budget
  figures, `routes/needs-you.ts`); and `GET /api/v1/decisions` filtered to an owner-only kind (`money`, `legal`,
  `access`, `release` — `isMemberVisibleKind`, `routes/decision-log.ts`).
- **Refused before the owner check** — routes the route matrix gates with `trackerAccess`
  (`auth/tracker-access.middleware.ts`): "an identity with no policy actor (the service) gets 403 `owner-only`"
  (`auth/tracker-matrix.ts`), whatever the row would otherwise admit. That is every `…/team-config` route (`GET`,
  `PUT`, `/reset`, `/import`, `/resolved`, `/revisions`, `/revisions/:n`, `routes/team-config.ts`), a job's cost as part of
  `GET …/jobs` or `GET …/jobs/:id` (`routes/jobs.ts`), and `GET`/`PUT …/schedule` (`routes/schedule.ts`) — so
  "budget" here is never read as covering the team-config document itself, only the figures above.

The token cannot reach production: the auth middleware refuses a service token there even with
`ALLOW_SERVICE_TOKEN=true` set, so every row above stays owner-only in the deployed app.

What a member's **runner** may do is the existing job matrix for the role of the job it claimed
(`tracker-matrix.ts`), unchanged, with these structural limits for a job whose `for_user_id` is set or whose
runner claims through a grant: never role `orchestrator`; never `…/jobs/:id/children`, `…/prs/:n/reviews` or the
merge; never a `workflow-change` item; never `needs_local`; and role `pm` only as an `assign` job under the narrow
`assign` profile ("Assignment"), never the `pm` matrix. A spec walks the matrix and fails on a row a granted
job could reach beyond that.

## Revised D3 (replaces the D3 rule of ADR 0008 decision 12)

ADR 0008 decision 12 said: *"in an account with several owners a subscription-capable runner under `all` serves
the enrolling owner's projects only"*. That sentence is replaced by:

> **A Claude subscription serves a project only as its holder's own work on a project the holder belongs to.**
> Three conditions, all required, all recorded:
> 1. **Membership** — the runner's enroller is an owner or a member of that project.
> 2. **Consent** — the enroller has, by their own request from their own session, put that project on that runner:
>    an explicit scope entry in their own account (the 0036/0046 mechanics), or a `runner_grants` row they offered
>    for another account's project, after reading the consent text.
> 3. **Own action** — for another account's project, every job the runner takes was started by the holder: they
>    moved a task assigned to them to In progress, or their own auto-queue did it inside the window they opened.
>    **Opening an auto-queue window is itself the holder's action, for that window only**: inside it the runner may
>    take the holder's assigned work and, when the holder's grant holds `pm`, the project's `assign` jobs — and
>    nothing else. A window never opens or extends itself.
>
> The holder can pause or withdraw at any moment, alone. No owner, operator, PM agent or setting can make a
> subscription serve a project otherwise; nothing here permits a subscription credential on a machine we operate,
> or the console seeing, storing or relaying one (ADR 0008 decisions 7 and 12 stand).

Consequences for the code that exists: `runnerServesSql` and `non_enroller_projects` (0046) already implement
conditions 1–2 inside one account and stay as they are; the grant term (below) implements 1–3 across accounts and
is the only new way a runner reaches a project. The consent text shown at the offer is versioned
(`runner_grants.consent_version`); its wording is owner question 2. The grey zone ADR 0008 decision 10 records
(unattended use of a personal subscription) is each holder's own accepted risk and is named in that text; the
working window of the auto-queue exists to keep member use attended («формат онлайн»).

## Member runners

**Enrolment** is unchanged: the member enrols into their personal account. Nothing about a runner is learned by
another account until a grant is offered.

**Grant lifecycle.** `offered` (member) → `active` (admitted by a project-account owner, compare-and-set on the
runner key's fingerprint, as intents do) → `ended` (`withdrawn` by the member, `revoked` by an owner, `expired`
after `GRANT_OFFER_TTL_HOURS` unadmitted, or by cascade: membership removed, access level lowered to `read`, the last granted team role removed, runner
revoked, project archived). Removing one of several team roles narrows the grant instead; in both cases the live
jobs of the lost role are cancelled with their tokens cleared and their repository tokens revoked, as a hard
removal does. `paused_at` is the member's switch and admits no claim while set. A grant's `roles` can only
be narrowed after admission; widening is a new offer. The effective roles at every claim are `grant.roles ∩
project_members.team_roles`, so a role change can never be outrun by a stale grant row: the claim reads the intersection even before the cascade
above has narrowed or ended the grant.

**What the grant carries**: `access_source` (`subscription` | `api_key`, the member's declaration; the claim
response's `teamConfig.access.source` for that job is the grant's, and the runner refuses a credential-kind
mismatch exactly as ADR 0009 decision 3); `max_parallel` (1..5; above 1 only on the `container` backend, ADR 0006);
`budget_monthly_usd` (nullable; reconciled into `grant_spend` at `finish` from the runner's reported cost and, when
reached, pauses the grant with `paused_by = 'system:budget'` — the member's money is never counted in the project's
`project_spend` budget and never stops the owner's team).

**The claim.** The pinned invariant "a runner claims only inside its account" (`r.account_id = jobs.account_id`,
R-SCOPE-3) becomes **two disjuncts plus one named exception**, all three in one SQL fragment with its own spec, as
`runnerServesSql` is today. Nothing outside that fragment admits a runner to a job.

1. **Own account**: the account equality with the existing project term, for a job with `for_user_id IS NULL`.
2. **Pinned through a grant**: an active, unpaused grant of this runner for this job's project whose `user_id =
   jobs.for_user_id`, whose effective roles hold the job's role, whose `max_parallel` and budget admit one more,
   and whose reported model for the role meets `min_model`.
3. **The `assign` exception** (decision 13): the job is unpinned (`for_user_id IS NULL`) **and** its kind is
   `assign`; this runner has an active, unpaused grant for the job's project whose effective roles include `pm`;
   that grant's auto-queue is on and unexpired (`auto_queue_until > now`); the grant's `max_parallel` and budget
   admit one more and its reported model meets `roles.pm.min_model`. No other unpinned kind, and no other role, ever
   passes through a grant.

A job claimed under 2 or 3 gets `jobs.grant_id` stamped by the claim, so every later check, cancellation and audit
row finds it by the grant, pinned or not. The team's pause, the role's `enabled` and `max_parallel`, and the
project's budget stop still apply to all three. The account's entitled concurrency (#746) counts house jobs only
(decision 15; input to #1332). The `runner` identity's scope gains "the projects of its active grants";
`projects/lookup.ts` answers 404 for anything else.

**Isolation.** A granted job gets: a fresh workspace and clone of **that project's repository only**, through a
per-job token minted for `repository_ids: [projects.repo_id]` at claim and revoked at `finish` (3b); the job token
(useless off the claiming runner, `job-runner-mismatch`); the resolved team config; non-secret dev config. It does
not get the project account's other projects, its runners' names, its audit log, its budget, another member's
anything. On the member's host the backend must be `container` or `user` (the plant-then-verify test of ADR 0008
decision 8 runs across **two accounts on one runner**: a job of the member's personal project and a job of the
granting project leave nothing for each other). The workspace is wiped after every job; that is hygiene the runner
performs and reports, not a control against the host's owner (RR19).

**Attribution.** `jobs` records `runner_id`, `grant_id`, `for_user_id` and the model the runner reported;
`verdicts` records `grant_id` and the reviewer's user id. The project's views show the holder as a person and a
role («Анна · QA»), never the runner's name or host; the member's own account shows what their runner ran for
whom: project, role, item number, model, duration, reported cost. Analytics (#1162) attributes by holder; money
stays owner-only on the project side and holder-only on the member side.

**Member controls**, all in the member's own account and effective at the next claim: pause and resume a grant or
the whole runner (0028); withdraw a grant (soft: the "Leaving" flow for that project); `max_parallel`; the monthly
budget; the auto-queue; narrowing roles; the job history above.

**Open for #1331, not built.** The grant is already the contract between a capacity holder and a project:
`runner_grants.terms` (JSON, CHECKed to `{}` today) is where a rate and a settlement reference would sit, and
`grant_spend` is the meter. A grant requires project membership; a marketplace would need its own admission rule,
a legal answer and a new ADR.

## Assignment

**Who writes what.**

| Step | Actor | Route | Effect |
| ---- | ----- | ----- | ------ |
| Assign | a `pm` job of the project (`assign` kind) | `POST …/assignments {item, role, assignee, review?}` | row `assigned`; refused unless the item is approved and workable, the assignee holds the role with an active grant, and their open assignments are below `ASSIGNMENTS_OPEN_MAX_PER_MEMBER` |
| Start | the assignee | `POST …/assignments/:id/start` | row `started`; the item moves to `in-progress` and the job (`task`, or `review` for a verdict role) is enqueued with `for_user_id`, in one batch |
| Auto-start | the server, for a member whose auto-queue is on | (the Cron sweep and each `finish`) | the same batch as Start, oldest assignment first, up to the queue's parallelism |
| Request more | a member with an active grant | `POST …/assignments/requests` | a request row; wakes an `assign` job; one open request per member and project, `REQUEST_MORE_COOLDOWN_MINUTES` between two |
| Release | the assignee | `POST …/assignments/:id/release {note}` | row `released`; a running job gets the 15-minute wrap-up of "Leaving" |
| Return | the server | — | row `returned` with a reason (`start-timeout`, `runner-lost`, `member-left`, `member-removed`, `grant-ended`, `job-failed`) |
| Reassign / cancel | a `pm` job | `POST …/assignments/:id/reassign`, `…/cancel` | a new row pointing at the old one (`previous_id`), or `cancelled` |

**State machine.**

```
assigned ──(member: start | auto-queue)──────────────▶ started ──(job finished, PR linked)──▶ done
assigned ──(member: release)─────────────────────────▶ released
assigned ──(ASSIGNMENT_START_TIMEOUT_HOURS)──────────▶ returned   start-timeout
assigned ──(PM: cancel)──────────────────────────────▶ cancelled
started  ──(member: release; wrap-up ≤ 15 min)───────▶ released
started  ──(RUNNER_LOST_AFTER_MINUTES offline)───────▶ returned   runner-lost
started  ──(job failed or lost)──────────────────────▶ returned   job-failed
assigned | started ──(leave, removal, grant ended)───▶ returned   member-left | member-removed | grant-ended
released | returned ──(PM: reassign)─────────────────▶ a new row (previous_id), or the house takes the item
```

One live assignment per (item, role); `done`, `released`, `returned` and `cancelled` are final for the row. A
returned or released row carries what the next holder needs: the branch, the last pushed head the console saw,
the previous job's summary and the member's note. **Resume from the last push**: the next job (a member's or the
house's) checks out that branch at that head; nothing unpushed is recovered, and the row says so.

**Timeouts.** `ASSIGNMENT_START_TIMEOUT_HOURS` (24; `members.start_timeout_hours` 1..168 in the team config): the
Cron sweep returns an unstarted assignment and wakes an `assign` job; the member is nudged at 75 % of it.
`RUNNER_LOST_AFTER_MINUTES` (15; `members.lost_after_minutes` 5..120): no heartbeat from the claiming runner for
that long ends the job as `lost` and returns its assignment.

**Auto-queue** (per grant): `{enabled, window_hours, parallel, roles}`. Switching it on is the member's action and
opens a window of `AUTO_QUEUE_WINDOW_HOURS` (8; 1..12) that closes by itself; `parallel` defaults to
`AUTO_QUEUE_PARALLEL_DEFAULT` (1) and never exceeds the grant's `max_parallel`. It never extends itself, never
takes unassigned work (but `assign` jobs, decision 13) and stops when the grant pauses.

**What a PM reads** (`GET …/members/load`, the `assign` job and owners): per member and role — grant state, runner
presence (`last_seen_at` ≤ 5 minutes), auto-queue on and until when, open assignments, started jobs, the
parallelism cap, items done in the last 7 days, the last start. Ids, enums, counts and instants only: no name
beyond the display name, no host, no money. The plugin's `pm-assign` skill ranks by free capacity, then by the
longest idle; for a review it prefers a holder other than the author's when one is free (see "Gate"). When no `pm`
runner is available the request waits, and both the member and the owner see why.

**The `assign` profile.** `pm` is never an assignable role: the only `pm` work a grant can reach is an `assign`
job, and an `assign` job never holds the `pm` rows of the tracker matrix. Every job of kind `assign` — and, as a
second lock, any job whose `grant_id` is set and whose role is `pm`, whatever its kind — is judged by its own
profile, a separate matrix actor:

| Allowed | Denied (403 `assign-profile`) |
| ------- | ----------------------------- |
| read items and their status, labels, tier and holders; `GET …/members/load`; `GET …/assignments`, `GET …/assignments/requests`; `GET …/team-config/resolved`; `POST …/assignments`, `…/reassign`, `…/cancel`; its own job's events and finish | the PM chat (`…/chat*`, every method — RR15: secrets get pasted there); the queue and ranks; sprints and sprint commands; item creation and edits; status moves; labels; asks, decisions, approvals and requests; comments; `…/jobs/:id/children`, reviews, verdicts, merge; team config, members, grants; money, audit, runner names |

The house's own `chat` and planning jobs keep the `pm` matrix and are never claimable through a grant (the claim's
exception names the kind). The matrix spec walks every route as an `assign` job on a house runner and on a granted
runner and fails on any row outside the left column.

**Prompt boundary.** An `assign` job reads items and load through its job token; its writes are
`{item, role, assignee}` — numbers, an enum and a user id checked against rows. No text an item, a comment or a
member wrote reaches a route as an instruction, and `promptOf` stays byte-stable (ADR 0010 decision 6). At most
`ASSIGNMENTS_PER_JOB_MAX` (20) writes per job, judged inside the INSERT.

## Secrets and access levels

Levels mirror a VCS host's: `read` < `write` < `maintain` < `owner`. A class is released to a job only when the
job's holder has the level **and** the class is one a runner may ever hold.

| Secret class | What it is | `read` | `write` | `maintain` | `owner` (house runners) |
| ------------ | ---------- | ------ | ------- | ---------- | ----------------------- |
| `repo-token` | per-job token for the project's repository, minutes-lived, revoked at `finish`; read-only for review roles | — | yes | yes | yes |
| `dev-config` | non-secret configuration: commands, public URLs, feature flags | view | yes | yes | yes |
| `test` | credentials of throwaway test services | — | — | **reserved** (none exists; a later decision defines them) | yes, when they exist |
| `deploy` | stage/production/CI deploy secrets (GitHub Environments) | — | — | — | never in a job: Actions only (workflow.md) |
| `inference` | the Claude credential of the runner's own host | the holder's own, never the console's to give | | | |
| `owner-vcs` | `user_connections`, the App key, `PT_*` | — | — | — | never to a member's runner |

`SECRET_CLASS_MIN_LEVEL` is one table in `@shared/contracts`; extending a level is a one-row change with the
security label, plus the store for that class, which does not exist yet. The default level for an invited member
is `write`. A project that grants a member runner must keep deploy secrets in Environments restricted by branch
and nothing secret reachable from a pull-request workflow (RR20); the readiness screen says so.

## Gate

- **Any holder's verdict counts.** A `review` job pinned to a member is enqueued by Start on a review
  assignment; its verdict is signed with the grant's role key and passes every check of #1102 in the same order,
  with `verdict-key` now meaning "the live key of this runner for this role **and this grant's project**".
  Member verdicts exist only as console rows, so a project with a member holding a verdict role needs
  `gate_source = 'console'`; the grant's admission refuses a verdict role otherwise (`409 gate-source-github`).
- **Minimum model.** `roles.<role>.min_model` is one of `MODEL_ALLOW_LIST` or `null`; `MODEL_RANK` orders the
  list (Haiku < Sonnet < Opus < Fable) and lives beside it. Defaults: `qa` and `reviewer` Sonnet, `security` Opus
  (the `economy` preset's values, so no project's gate changes), others `null`. Refusal rule: `rank(reported) <
  rank(min_model)` → no claim for that role on that runner; a verdict → `409 verdict-model-below-min`; the gate
  read lists such a stored verdict under `why` as not counting after the floor was raised. `security` keeps its
  "never Fable" bound.
- **Accepted cost — self-review.** One member holding a developer role and a verdict role can author and review
  the same PR in two jobs on one host. The lineage rule (no verdict from the job that pushed) still holds per job
  and does not see the person. Accepted by the owner. Kept visible, not prevented: `verdicts.same_person` is set
  at insert when the reviewer's user id equals the user id of any job that pushed to the head; the gate read's
  `why`, the PR row and the run view mark it; `verdict.self-review` is an audit event; analytics counts it; the PM
  skill prefers another holder when one is free.
- **Accepted cost — the model is reported.** The signature proves which runner signed, not what ran. A member can
  report any model. Bounded by: the owner chooses who holds verdict roles; every verdict names the person; CI and
  the ruleset (R1) do not depend on it. RR18.
- **Unchanged**: the fixed check order, append-only rows, fork heads never reviewed, the gate re-run inside the
  merge, the merge itself (house `orchestrate` step only).

## Leaving, removal and a lost runner

| Flow | Trigger | What happens | Timing |
| ---- | ------- | ------------ | ------ |
| **Soft leave** | the member: leave a project, leave an account, withdraw a grant, release a started assignment | No new start or claim at once for what is being left. Each affected running job is told to wrap up; the **runner itself** (not the model) commits the worktree as a WIP commit and pushes the job's branch, then finishes `member-left`; its assignment is `returned` (or `released`) with the branch, head and notes. What ends then depends on the trigger. **Release of an assignment**: that assignment only; the grant, roles and membership stay. **Withdraw a grant**: that grant `ended` and its role keys revoked; the membership, roles and seat stay, and the member may offer another runner. **Leave a project**: every grant for it ended, the `project_members` row removed; the account membership and seat stay. **Leave an account**: all of the above for each of its projects, then the membership removed and the seat freed. | `SOFT_LEAVE_GRACE_MINUTES` = 15 (owner decision); at the deadline the console hard-cancels what is left |
| **Hard removal** | an owner removes a member (from a project or the account), lowers them to `read`, removes a granted team role, or revokes a grant | One batch: the membership rows named by the action deleted or changed, the affected grants `ended` (or narrowed), their role keys revoked (trigger), and **every live job of those grants cancelled with its token cleared — found both by `jobs.for_user_id` and by `jobs.grant_id`, so an unpinned `assign` job claimed through the grant is cancelled too**; assignments `returned`. Per-job repository tokens are revoked right after the batch. Every later job-token write, heartbeat, event and finish re-judges the grant by `jobs.grant_id` inside its own batch. Unpushed work may be lost. The seat is freed only when the account membership is removed. | immediate; a repository token that could not be revoked dies within its lifetime (RR21) |
| **Lost runner** | no heartbeat | The job ends `lost`, the assignment is `returned(runner-lost)`, an `assign` job wakes; the next holder resumes from the last push. The grant stays; the member is told. | `RUNNER_LOST_AFTER_MINUTES` = 15 |

A removed person keeps their user, identities and personal account; their sessions lose the scope at the next
request (memberships are read per request). The last owner cannot leave (0018). An account owner who wants to
leave first hands the role over (step-up on both the grant and the demotion).

## Approver, the decision log and reversal

`decisionRefusal` admits a new policy actor `approver` (a member with `project_members.approver = 1` on the ask's
project) for asks whose `category ∈ {scope, design}` and for the two writes that are those same decisions reached
without an ask — approving a `proposed` item (a `scope` decision) and approving a design (a `design` decision),
exactly what owner decision 8 gives and nothing beyond it: no other status or flag an owner sets. The `owner_decisions` row records `decided_by_user_id` and `decided_as` (`owner` | `approver`), and
is what #1327's log lists and searches; an approver's decision pushes a line to the owners. **Reversal**:
`POST …/decisions/:id/reverse {reason}` (owner only) appends a row with `reverses_id`; its effects are applied in
the same batch where they still can be (the item back to `proposed`, the design back to awaiting approval, an
unstarted assignment cancelled) and, where work has started, the item becomes `blocked` with the reason and its
live jobs are cancelled. A merged PR is never reverted by a reversal. A reversal cannot be reversed; the owner
decides again.

## Seats

A seat is a person in an account: one `account_members` row, any role, owners included. A person in two accounts
holds a seat in each; a personal account's only member is its owner and costs nobody a seat. Pending invites hold
no seat; the count is judged inside the accept batch against `entitlementsOf(account).max_members` (default 2 on
`free` until #1332 decides), so two invites racing for the last seat cannot both win. The invite screen shows
"seats used / available" and warns before an invite that could not be accepted. Removing a member frees the seat
at once. Runners, grants, jobs on members' runners and personal accounts are outside every plan limit; whether
member-runner jobs should ever count against the account's concurrency entitlement is #1332's to confirm.

## «Ждут вас» per person and notifications

`GET /api/v1/needs-you` answers the caller's own rows, derived, never stored:

| Audience | Rows |
| -------- | ---- |
| Owner | everything it shows today, plus: a grant awaiting admission; a «Хочу ещё» nobody answered for want of a PM runner; a returned assignment nobody took; an approver's decision made today (FYI, with «Отменить решение»); seats exhausted with an invite pending |
| Approver | open `scope` and `design` asks, designs awaiting approval and `proposed` items of their projects |
| Member | «Назначено вам» — assignments not started, with the time left; a started job that stopped (failed, lost, budget); a grant admitted, paused by its budget or ended; work returned to the PM from them |

Push goes to members too (`push_subscriptions` are already per user; the `own-devices` and `own-notices` rules
widen from account owners to any member for their own rows): assigned, the start-timeout nudge, runner lost, grant
admitted or ended, removed from a project, decision reversed. Each device in its own language, title plus project
name only, `Topic` per row, at most `MEMBER_PUSH_PER_HOUR` (10) per user; the row in «Ждут вас» is the record, the
push a nudge (the #793 rule). ru copy addresses the reader as «вы».

## Data model delta

Migration numbers are placeholders (`00XX_…`): the next free number when the PR opens, renumbered on rebase.

| Table | Change | Migration | Notes |
| ----- | ------ | --------- | ----- |
| `user_identities` | new: `id` ULID PK, `user_id` → `users`, `provider` (`google` \| `github` \| `gitlab`), `subject` (≤ 255), `email NULL`, `email_verified` (0/1), `login NULL`, `linked_at`, `last_used_at`; UNIQUE (`provider`, `subject`); identity columns kept by trigger; the last identity of a user is never deleted (trigger) | `00XX_user_identities` | Backfilled from `users.provider`/`provider_user_id`. |
| `users` (rebuilt) | `provider` and `provider_user_id` leave for `user_identities`; `+ display_name` stays (0038); `email` becomes display only | `00XX_user_identities` | One rebuild with `PRAGMA defer_foreign_keys`, indexes and triggers under the same names (the 0045 pattern). `access_subject` stays until the fallback window ends. |
| `auth_states` | new (planned by ADR 0008, never created): `state_hash` PK, `kind` (`sign-in` \| `link`), `provider`, `pkce_challenge`, `nonce_hash NULL`, `session_id_hash NULL`, `invite_token_hash NULL`, `created_at`, `expires_at`, `used_at NULL`; used once (trigger) | `00XX_auth_states` | 10 minutes; swept on use. ADR 0008's `setup` kind (the installation setup URL) is T-4's and is added by that slice, not here. |
| `sessions` | `+ identity_id` → `user_identities`, `+ auth_at`, `+ verified_email NULL` (what this sign-in proved, for the invite match) | `00XX_auth_states` | |
| `invites` (rebuilt) | `+ email NOT NULL` (case-folded), `+ projects` JSON (`[{slug, accessLevel, approver, teamRoles}]`, guard-validated, ≤ 4 KB); `login` and the open-invite CHECK dropped; ≤ `INVITE_TTL_HOURS`; used once (trigger) | `00XX_invites_email` | No live invite exists to migrate. |
| `accounts` | `+ kind` (`team` \| `personal`, default `team`) | `00XX_invites_email` | A personal account: `entitlements.max_projects = 0` until self-service opens (owner question 3). |
| `account_members` | `+ leaving_at NULL` | `00XX_project_members` | |
| `project_members` | new: PK (`project_slug`, `user_id`), `account_id`, `access_level` (`read` \| `write` \| `maintain`), `approver` (0/1), `team_roles` JSON (⊆ `MEMBER_TEAM_ROLES`), `added_by`, `added_at`, `leaving_at NULL`; a trigger keeps `account_id` = the project's and requires an `account_members` row | `00XX_project_members` | Owners need no row. |
| `runner_grants` | new: `id` ULID PK, `runner_id` → `runners`, `runner_account_id`, `user_id`, `project_slug`, `project_account_id`, `roles` JSON, `access_source`, `max_parallel` (1..5), `budget_monthly_usd NULL`, `consent_version`, `consented_at`, `state` (`offered` \| `active` \| `ended`), `admitted_by NULL`, `admitted_at NULL`, `paused_at NULL`, `paused_by NULL`, `auto_queue` JSON, `auto_queue_until NULL`, `terms` JSON CHECK `= '{}'`, `ended_at NULL`, `end_reason NULL`; one live grant per (`runner_id`, `project_slug`); identity columns kept; `ended` is final; `user_id` must own `runner_account_id` and hold a `project_members` row (trigger at insert and at admission) | `00XX_runner_grants` | |
| `grant_spend` | new: PK (`grant_id`, `month`), `spent_usd`, `jobs` | `00XX_runner_grants` | The member's meter; never read by the project's budget. |
| `role_keys` | `+ grant_id NULL` → `runner_grants`; the live-key index becomes (`runner_id`, `role`, `coalesce(grant_id, '')`); a trigger revokes a grant's keys when it ends | `00XX_runner_grants` | `NULL` = the runner's own account, as today. |
| `jobs` | `+ for_user_id NULL`, `+ grant_id NULL` (stamped by a claim through a grant, pinned or not), `+ assignment_id NULL`, `+ model_reported NULL`; CHECK `(for_user_id IS NULL) = (assignment_id IS NULL)`; index on (`project_slug`, `for_user_id`) for live jobs; job kind `assign` seeded in `job_kinds` | `00XX_assignments` | `ADD COLUMN` only: no rebuild of `jobs`. |
| `assignments` | new: `id` ULID PK, `account_id`, `project_slug`, `item_id`, `role`, `kind` (`task` \| `review`), `pr_number NULL`, `assignee_user_id`, `state` (`assigned` \| `started` \| `done` \| `released` \| `returned` \| `cancelled`), `reason NULL` (enum), `note NULL` (≤ 2 000, plain text), `resume_branch NULL`, `resume_head_sha NULL`, `previous_id NULL`, `assigned_by_job_id`, `assigned_at`, `started_at NULL`, `ended_at NULL`; one live row per (`item_id`, `role`) (partial unique index); final states final (trigger) | `00XX_assignments` | |
| `assignment_requests` | new: `id`, `project_slug`, `user_id`, `created_at`, `answered_at NULL`, `answered_by_job_id NULL`; one open per (`project_slug`, `user_id`) | `00XX_assignments` | «Хочу ещё». |
| `verdicts` | `+ grant_id NULL`, `+ reviewer_user_id NULL`, `+ model NULL`, `+ same_person` (0/1, default 0); `verdicts_key_live` also requires the key's grant to be this project's | `00XX_verdict_model` | Payload `v: 2` adds `model`; `v: 1` stays valid for house runners until they update. |
| `owner_decisions` | `+ decided_by_user_id NULL`, `+ decided_as` (`owner` \| `approver`, default `owner`), `+ reverses_id NULL` (unique: a decision is reversed once) | `00XX_approver_decisions` | Append-only as today. |
| `team_configs` | no schema change; the document gains `roles.<role>.min_model` and `members` (see below) | — | Fixtures and the plugin's lock change (ADR 0009 decision 10). |

**Team config (`team-config/v1`, additive; amends ADR 0009 decisions 2 and 6).** `roles.<role>.min_model`:
`null` or a `MODEL_ALLOW_LIST` id, never above the role's own bound, and `≤ rank(roles.<role>.model)` (the house
must be able to meet its own floor). `members`: `{ "start_timeout_hours": 24, "lost_after_minutes": 15 }`.
`ResolvedTeamConfigDto` carries both. **Role holders and grants are deliberately not in the document**: revisions
are append-only and owner-written, while holders are personal data that must be deletable (T-6) and a grant is
written by two parties. A job is explained by `team_config_revision` plus `grant_id` and `assignment_id`.

## API routes and scope rules

Deny by default: every row is added to `ROUTE_SCOPES` and, for project routes, to the tracker matrix; the
inventory spec fails on any route missing here. New scope rule **`sign-in`** (no identity yet: the state, the
pre-auth cookie or the invite token in the body admits the caller; rate-limited per IP by `door-rate-limits.ts`).
`own-user` means the session's user and nothing addressed by an id from the request. "Owner" is an `owner` member
of the account in the path (or of the project's account). Every cookie-borne write keeps the CSRF rules; step-up
is marked ↑.

| Route | Method | Who may call | Scope rule and check |
| ----- | ------ | ------------ | -------------------- |
| `/api/v1/auth/providers` | GET | anyone | `public`; enabled providers of the environment only |
| `/api/v1/auth/:provider/start` | POST | anyone | `sign-in`; provider from an allow-list; sets pre-auth; body may carry an invite token (hashed into the state, never echoed) and a post-login path checked against a same-origin allow-list |
| `/api/v1/auth/:provider/callback` | GET | anyone | `sign-in`; state + pre-auth + PKCE + nonce; exact registered `redirect_uri`; creates a session or answers `sign-in-invite-only`; redirects only to the allow-listed path stored with the state |
| `/api/v1/auth/sign-out` | POST | signed-in user | `own-user`; revokes this session |
| `/api/v1/me` | GET | signed-in user | `own-user`; profile, identities (provider, masked email), memberships, project roles |
| `/api/v1/me/sessions` | GET | signed-in user | `own-user` |
| `/api/v1/me/sessions/:id/revoke`, `/api/v1/me/sessions/revoke-all` | POST | signed-in user | `own-user`; the id must be the caller's (404 otherwise) |
| `/api/v1/me/identities/:provider/link/start` | POST ↑ | signed-in user | `own-user`; state bound to the session |
| `/api/v1/me/identities/:provider/link/callback` | GET | signed-in user | `own-user`; the state's session must be the request's; `409 identity-taken` |
| `/api/v1/me/identities/:id` | DELETE ↑ | signed-in user | `own-user`; never the last identity |
| `/api/v1/me/assignments` | GET | signed-in user | `own-user`; the caller's assignments across their projects |
| `/api/v1/invites/lookup` | POST | anyone holding a token | `sign-in`; token in the body; one 404 for unknown, expired, used, revoked |
| `/api/v1/invites/accept` | POST | signed-in user | `own-user`; token in the body; verified-email match and the seat count inside the batch |
| `/api/v1/accounts/:id/invites` | GET, POST ↑ | owner | `account`; step-up for every invite; POST answers the link once; `security` among the team roles needs `confirmSecurityRole: true` |
| `/api/v1/accounts/:id/invites/:invite/revoke` | POST | owner | `account`; the invite must be the account's |
| `/api/v1/accounts/:id/members` | GET | owner | `account` (exists; gains seats used and available) |
| `/api/v1/accounts/:id/members/:user` | PATCH ↑ | owner | `account`; role `owner` \| `member`; last-owner trigger |
| `/api/v1/accounts/:id/members/:user` | DELETE ↑ | owner | `account`; hard removal; never oneself as the last owner |
| `/api/v1/accounts/:id/members/me/leave` | POST | member of the account | `account-member` (new rule: any membership in `:id`); soft leave |
| `/api/v1/projects/:slug/members` | GET | owner, project members | `project`; `read` level gets names and roles only |
| `/api/v1/projects/:slug/members/:user` | PUT ↑, DELETE ↑ | owner | `project`; the user must be a member of the project's account; team roles ⊆ `MEMBER_TEAM_ROLES`; adding `security` needs `confirmSecurityRole: true`; lowering to `read` or removing a role runs the grant cascade in the batch |
| `/api/v1/projects/:slug/members/me/leave` | POST | project member | `project`; soft leave of this project |
| `/api/v1/projects/:slug/members/load` | GET | owner; the project's `assign` job | `project`; `assign` profile `READ` row; ids, enums, counts, instants |
| `/api/v1/accounts/:id/runners/:runner/grants` | GET, POST ↑ | owner of the runner's account | `account`; POST is the offer: the caller must hold a `project_members` row with those roles in the named project (404 `project-not-found` otherwise — the slug is never confirmed) |
| `/api/v1/accounts/:id/runners/:runner/grants/:grant` | PATCH | owner of the runner's account | `account`; pause/resume, caps, budget, auto-queue, narrowing roles |
| `/api/v1/accounts/:id/runners/:runner/grants/:grant/withdraw` | POST | owner of the runner's account | `account`; soft end |
| `/api/v1/accounts/:id/runners/:runner/jobs` | GET | owner of the runner's account | `account`; what the runner ran, across grants: ids, project slug, role, model, times, reported cost |
| `/api/v1/projects/:slug/runner-grants` | GET | owner; a member sees their own | `project`; no host, no key material beyond the fingerprint |
| `/api/v1/projects/:slug/runner-grants/:grant/admit` | POST ↑ | owner | `project`; `{fingerprint}` compare-and-set; refuses backend, version, hosted, verdict role on a GitHub gate |
| `/api/v1/projects/:slug/runner-grants/:grant/revoke` | POST | owner | `project`; hard end |
| `/api/v1/projects/:slug/assignments` | GET | owner, project members | `project`; a member sees their own rows in full, others' as holder and state |
| `/api/v1/projects/:slug/assignments` | POST | the project's `assign` job | `project`; `assign` profile row (role `pm`, kind `assign`); cap inside the INSERT |
| `/api/v1/projects/:slug/assignments/:id/start`, `…/release` | POST | the assignee | `project`; `assignee_user_id` = the session's user, judged inside the batch |
| `/api/v1/projects/:slug/assignments/:id/reassign`, `…/cancel` | POST | the project's `assign` job | `project`; `assign` profile row |
| `/api/v1/projects/:slug/assignments/requests` | POST | project member with an active grant | `project`; one open per member; cooldown |
| `/api/v1/projects/:slug/assignments/requests` | GET | owner; the project's `assign` job | `project`; `assign` profile `READ` row |
| `/api/v1/projects/:slug/decisions` (exists) | POST | owner; approver for `scope` \| `design` | `project`; `decisionRefusal` by actor and category, effect-level owner-only list |
| `/api/v1/projects/:slug/decisions/:id/reverse` | POST | owner | `project` |
| `/api/v1/projects/:slug/team-config` (exists) | PUT | owner | `project`; `min_model`, `members` validated by the guard |
| `/api/v1/runner/jobs/claim` (exists) | POST | runner | `runner`; the claim fragment: two disjuncts plus the `assign` exception |
| `/api/v1/runner/keys` (exists) | POST | runner | `runner`; `grant` optional; the grant must be this runner's and active |
| `/api/v1/runner/self` (exists) | GET | runner | `runner`; lists its active grants (id, project slug, roles) |
| `/api/v1/needs-you`, `/api/v1/overview`, `/api/v1/analytics*` (exist) | GET | signed-in user | `projects`; the caller's projects (`scopedProjectsOf` over `project_members` for a member) |
| `/api/v1/push*`, `/api/v1/notices*` (exist) | — | signed-in user | `own-devices`, `own-notices`; widened from owners to any member, own rows only |

Not added, on purpose: no route by which an owner, an approver or a member writes an assignment; no route that
lists users by email; no route that reads another account's runner beyond its grant row.

## Audit events

Written in the same batch as the action, ids and enums only (ADR 0008 decision 5), into the account the action
belongs to; a grant event is written to **both** accounts.

`auth.signed-in {provider}`, `auth.sign-in-refused {reason}`, `auth.signed-out`, `auth.session-revoked`,
`identity.linked`, `identity.unlinked`, `identity.link-refused {reason}`, `auth.door-changed {from, to}`
(deploy-time, written at first request under the new value); `invite.created`, `invite.revoked`,
`invite.accepted`, `invite.accept-refused {reason: email-mismatch | seats-exhausted | expired}`;
`member.joined`, `member.role-changed`, `member.leaving`, `member.left`, `member.removed`;
`project-member.added`, `project-member.changed {paths}`, `project-member.removed`;
`runner-grant.offered {consentVersion}`, `runner-grant.admitted`, `runner-grant.paused`, `runner-grant.resumed`,
`runner-grant.changed {paths}`, `runner-grant.withdrawn`, `runner-grant.revoked`, `runner-grant.ended {reason}`,
`runner-grant.budget-stop`, `auto-queue.opened {until}`, `auto-queue.closed {reason}`; `role-key.registered
{grant}`, `role-key.revoked {reason: grant-ended}`; `assignment.created`, `assignment.started {via: member |
auto-queue}`, `assignment.released`, `assignment.returned {reason}`, `assignment.reassigned`,
`assignment.cancelled`, `assignment.request-more`; `job.claimed {grant}`, `job.wrap-up-requested`,
`verdict.model-refused`, `verdict.self-review`; `decision.made {as}`, `decision.reversed`;
`team-config.changed` (existing; the paths now include `min_model` and `members`).

## Threat model

Component **C13 — Team members and member-owned runners** and residuals **RR18–RR23** are added to
`docs/security/309-threat-model.md` with this ADR (the architect's rows for the security role to review; the
security note on the first slice may tighten them). Its rows cover: account takeover through linking or a matching
email; login CSRF and session swapping on three providers; invite leakage and replay; a seat race; the Access
cutover locking the owner out or leaving two doors open; a granted runner reaching another project or account; a
grant offered for a machine the owner did not mean to admit; a malicious member runner forging verdicts,
misreporting its model, exfiltrating code or CI secrets, or keeping the workspace; a prompt-injected PM job
assigning unapproved work, flooding a member or targeting one; an ask mis-categorised to reach an approver;
revocation races (removal against a claim, a verdict, a push, a repository token); a member's subscription used
without their action; load and presence data as a privacy leak; the personal account as a way around invite-only.

## Security gate items

Every slice labelled `security` passes the SECURITY review; these are the criteria the reviews and the final gate
slice (M-21) check, each with a test that fails without the control:

1. OAuth/OIDC per provider: state single-use and expired after 10 minutes; pre-auth cookie mismatch, PKCE
   mismatch, wrong `nonce`, wrong `aud`/`iss`, an unverified email — each refused, nothing written. The
   `redirect_uri` is the exact registered constant; the post-login redirect is a same-origin allow-listed path (an
   absolute, scheme-relative or backslash URL is refused); no invite token in any redirect, query or `Referer`.
2. Unknown identity without an invite writes no row; the refusal is identical whether or not the email is known.
3. No code path links or merges by email: a spec greps the identity repo for a lookup by email outside the invite
   match, and an e2e signs in with provider B using user A's email and gets a second user or a refusal.
4. Invite: token only in a fragment and a POST body (sentinel test over logs and `audit_events`); single use under
   a race; email mismatch, expiry and revocation refused; the seat count judged inside the batch.
5. Step-up enforced on every ↑ route — identity link and unlink, **every** invite create, account role change
   and member removal, project-member PUT and DELETE, grant offer and grant admit — each refused with a session
   older than `STEP_UP_MAX_AGE_MINUTES`; session rotation on sign-in; "sign out everywhere" ends every session.
6. `AUTH_DOOR`: a spec asserts no `--var`, secret or route sets it; under `session` an Access JWT is refused on
   `/api/*` and still required on `/admin/*`.
7. Route inventory: every route of this ADR has a scope row; the matrix spec walks every route as owner, approver,
   member at each level, a granted job and a house job; a member of project P1 gets 404 on P2 of the same account.
   The same spec asserts the **`assign` profile**: an `assign` job (house or granted), and any `grant_id` job of
   role `pm`, reaches only the profile's allowed rows — chat, queue, sprints, item edits, status moves, approvals
   and decisions are each a 403.
8. Claim: two disjuncts plus the one named `assign` exception, all in one fragment; the three-account spec (owner
   A, member M, stranger S) asserts M's runner claims only M's pinned jobs of granted projects; unpinned, only kind
   `assign`, only with `pm` in the grant's effective roles, the grant unpaused and its auto-queue open and
   unexpired (each condition removed in turn → no claim); nothing of S; and nothing after pause, withdrawal,
   revocation, role removal, lowering to `read`, window end or budget stop.
9. A granted job cannot reach `…/children`, `…/reviews`, merge, a `workflow-change` item, or any route of another
   project; its repository token names one repository and no `workflows`/`actions`/`administration`/`secrets`.
10. Role keys: a key registered for grant G1 verifies nothing for G2 or for the runner's own account; ending a
    grant revokes its keys in the statement, and a verdict racing it is refused by the insert trigger.
11. Verdict `v: 2`: `model` is inside the signed text; below-floor refused with nothing written; `same_person`
    set from rows, never from the body.
12. Assignment writes: only a live `assign` job of that project; item approved and workable; assignee holds the role
    with an active grant; caps inside the INSERT; no free text from the job but the bounded, plain-text `note`.
13. Removal, leave and grant end: after the batch no claim, heartbeat, event, verdict, assignment write or finish
    of the affected jobs is accepted — found by `jobs.for_user_id` **and** by `jobs.grant_id`, so an unpinned
    `assign` job claimed through the grant is cancelled and re-judged like a pinned one; the repository tokens are
    revoked; the plant-then-verify test across two accounts on one
    runner passes on `user` and `container`.
14. Approver: `money`, `legal`, `access`, `release` asks and every effect-level owner-only write refused; the
    decision names its actor; reversal is owner-only and append-only.
15. No DTO of the project side carries a member runner's name, host, IP hash or credential kind beyond the grant's
    declared access source; no DTO of the member side carries the project's money, audit or other members' load.
16. Personal data: identities, emails and display names are covered by T-6 export and deletion; `audit_events`
    holds ids only.

## Slices

Build order; all after #437. Prerequisites outside this epic: **T-2** (done), **2-C** complete (#1102 S1–S3) and
**3b** (per-job repository tokens, console merge) before M-9; **#1327** for the log's screen (M-7 writes the rows
without it). Tiers per `reference/schedule-and-models.md`; `security` keeps the work off Fable and brings in the
security reviewer; migration numbers are placeholders. A **UX spec request** (below) precedes every `needs-design`
slice.

| Id | Title | Scope | Tier | `security` | `needs-design` | Depends on |
| -- | ----- | ----- | ---- | ---------- | -------------- | ---------- |
| M-1 | Identity data foundation | `user_identities` with the `users` rebuild and backfill, `auth_states`, `sessions` columns; repos; contracts and guards; `MEMBER_TEAM_ROLES`, `MODEL_RANK`, `SECRET_CLASS_MIN_LEVEL` | heavy | yes | no | #437 |
| M-2 | Sign in with Google and GitHub | provider modules behind one interface (OIDC verify, PKCE, state, nonce); `start`/`callback`/`sign-out`; invite-only refusal; exact `redirect_uri`, same-origin allow-listed post-login path, no invite token in a redirect or `Referer`; `/me`; the `sign-in` scope rule and door rate limits; sign-in screen; `docs/dependency-notes.md` | heavy | yes | yes | M-1, owner task O-1, owner question 1 |
| M-3 | Invites, members and seats | `invites` rebuild (email-bound), personal account on first sign-in, `lookup`/`accept` with the seat check, create/revoke/list, account members PATCH/DELETE (hard removal of a member with no grants yet), «Участники» and the acceptance flow | heavy | yes | yes | M-2 |
| M-4 | Linked identities and sessions | `link/start`/`callback`, unlink, step-up (`auth_at`), session list and revoke, Settings › Профиль | standard | yes | yes | M-2 |
| M-5 | Retire Cloudflare Access from `/api/*` | `AUTH_DOOR` var and its spec, the Access path limited to `/admin/*` under `session`, runbook with the way back, the production flip PR; deletion of the fallback after `ACCESS_FALLBACK_DAYS` as its own follow-up | standard | yes | no | M-3, M-4, owner task O-2 |
| M-6 | Project members and the permission matrix | `project_members`; step-up on PUT/DELETE; the `security`-role confirmation; member scope = project membership (`scopedProjectsOf`, `lookup.ts`); access levels and the approver flag in `policy.ts` and the matrix; member-view DTOs; roles editor in «Участники»; the matrix spec of gate item 7 | heavy | yes | yes | M-3 |
| M-7 | Approver decisions and reversal | `owner_decisions` columns; `approver` actor for `scope`/`design`; effect-level owner-only list; `…/decisions/:id/reverse`; rows in «Ждут вас»; push to owners | standard | yes | yes | M-6 |
| M-8 | Team config: minimum model and member timings | `roles.*.min_model`, `members.*` in the guard, presets, resolved view, Settings › Team fields; fixtures and the plugin lock bump; claim-time floor for house runners | standard | yes | yes | #437 |
| M-9 | Runner grants: data, routes, claim | `runner_grants`, `grant_spend`, `role_keys.grant_id`, `jobs` columns; offer/admit/pause/withdraw/revoke; the claim fragment (two disjuncts plus the `assign` exception) and its three-account spec; `jobs.grant_id` stamped at claim; cancellation and re-judging by `grant_id`; step-up on offer and admit; the `security`-role confirmation; runner identity scope; grant-scoped `POST /runner/keys`; per-grant access source in the claim response; cascades | heavy | yes | no | M-6, M-8, 2-C, 3b |
| M-10 | Runner: serving granted projects | `apps/runner`: grants from `/runner/self`, key storage per grant, per-grant credential-kind check, per-job repository token use, workspace wipe and its report, the runner-made WIP commit and push on wrap-up, `model` in `finish` and in verdict `v: 2`; two-account plant-then-verify; `docs/runbooks/runner.md` | heavy | yes | no | M-9 |
| M-11 | Settings › Runners for members and admission for owners | the member's grants (offer with the consent text, pause, caps, budget, withdraw, "what it ran"); the owner's admission screen with the fingerprint; readiness hints (gate source, Environments) | standard | yes | yes | M-9, owner question 2 |
| M-12 | Assignments: data, state machine, PM writes | `assignments`, `assignment_requests`, job kind `assign`, its wake and its narrow **`assign` profile** as a separate matrix actor (the `pm` matrix never applies to it); assign/reassign/cancel (the `assign` job), start/release (the assignee), pinned enqueue; the start-timeout and lost-runner sweeps; resume branch and head; `…/members/load`; contract fixtures | heavy | yes | no | M-9 |
| M-13 | Auto-queue | per-grant `{enabled, window_hours, parallel, roles}`; auto-start at `finish` and on the Cron; window end; switches on the claim's `assign` exception for `pm` holders (the fragment itself is M-9's) | standard | yes | no | M-12 |
| M-14 | Plugin: the PM assigns (`geeera/product-team-plugin`) | `pm-assign` skill coded against the M-12 fixtures: reads load and the approved queue, ranks, writes assignments, answers «Хочу ещё», prefers a reviewer other than the author; lock bump | standard | no | no | M-12 |
| M-15 | Member work view | «Назначено вам», start (also as the board's move to In progress), release with a note, «Хочу ещё», auto-queue switch with its countdown; the board card, the task view and the run view name the holder (person and role, or the house) | standard | no | yes | M-12, M-13 |
| M-16 | Gate: any holder, minimum model, self-review mark | verdict payload `v: 2`, `verdict-model-below-min`, the gate read re-judging the floor, grant-project key check in the route and trigger, `same_person`, `why` lines; golden fixtures | heavy | yes | no | M-8, M-9, M-10 |
| M-17 | Leave, removal and grant end | soft leave with the 15-minute wrap-up and deadline sweep; hard removal batch; repository-token revocation; cascades from role and membership changes; confirm dialogs | heavy | yes | yes | M-12, M-10 |
| M-18 | «Ждут вас» per person and member notifications | audience-scoped needs-you rows; push kinds for members with the hourly cap; `own-devices`/`own-notices` widened | standard | yes | yes | M-12, M-7 |
| M-19 | Attribution and analytics by holder | holder on job, PR and verdict read models; the member's "what my runner ran"; analytics by holder with the member/owner money split | standard | no | yes | M-12, M-16 |
| M-20 | Sign in with GitLab | the third provider module on M-2's interface | standard | yes | no | M-2, #309 Phase 5 |
| M-21 | Members security gate | the "Security gate items" list run and recorded: three-account e2e, the takeover and invite suites, the revocation-race suite (by `for_user_id` and `grant_id`), the `assign`-profile matrix walk, the step-up suite; SECURITY review of the production invite switch-on | standard | yes | no | M-1 … M-19 |

**UX spec request** (one `needs-design` issue for the `ux-designer`, before M-2): sign-in with three providers and
the invite-only refusal; the invite acceptance flow (lookup → sign in → what you get → accept; email mismatch,
expired, no seats); «Участники» (people, seats, access level, approver, team roles, invites, remove with its
consequences); Settings › Профиль (identities, sessions); the member's runner grants with the consent text and
controls, and the owner's admission; the member work view («Назначено вам», start, release, «Хочу ещё»,
auto-queue); the holder on board cards, task and run views; per-person «Ждут вас»; the self-review mark. ru is the
reference copy and addresses the reader as «вы».

**Owner tasks** (`kind:chore`, `needs:owner`, not questions): **O-1** — create a Google OAuth client and (for
M-20) a GitLab application per environment with the callback URLs from M-2, and put their secrets in `wrangler
secret` through the owner checklist. **O-2** — at M-5: link the Access identity, sign in through a session, create
the separate Access application on `/api/v1/admin/*`, then switch the production application for the console
and `/api/*` to bypass after the flip PR merges.

## Constants (team decisions, reversible with `/reject why`)

| Constant | Default | Bound or note |
| -------- | ------- | ------------- |
| `SOFT_LEAVE_GRACE_MINUTES` | 15 | **owner decision 7**, not a team default |
| `AUTO_QUEUE_WINDOW_HOURS` | 8 | **owner decision 2** for the default; member may set 1..12 |
| `ASSIGNMENT_START_TIMEOUT_HOURS` | 24 | decision 6's N; per project 1..168 (`members.start_timeout_hours`) |
| `RUNNER_LOST_AFTER_MINUTES` | 15 | decision 7's N; per project 5..120 (`members.lost_after_minutes`) |
| `AUTO_QUEUE_PARALLEL_DEFAULT` | 1 | ≤ the grant's `max_parallel` (1..5; > 1 on `container` only) |
| `ASSIGNMENTS_OPEN_MAX_PER_MEMBER` | 5 | per project |
| `ASSIGNMENTS_PER_JOB_MAX` | 20 | writes per `assign` job |
| `REQUEST_MORE_COOLDOWN_MINUTES` | 30 | per member and project |
| `INVITE_TTL_HOURS` | 72 | ADR 0008's bound, kept |
| `GRANT_OFFER_TTL_HOURS` | 168 | an unadmitted offer expires |
| `STEP_UP_MAX_AGE_MINUTES` | 15 | |
| `SESSION_IDLE_HOURS` / `SESSION_ABSOLUTE_DAYS` | 24 / 30 | ADR 0008, kept |
| `ACCESS_FALLBACK_DAYS` | 30 | the way back of decision 6 |
| `MEMBER_PUSH_PER_HOUR` | 10 | per user |
| Default access level of an invite | `write` | |
| `security` as a member's team role | extra owner confirmation (`confirmSecurityRole: true`, with step-up) on the invite or the project-member write | the role's verdict gates auth, data and secret changes; still the owner's choice (decision 5) |
| Default `min_model` | `qa`, `reviewer`: Sonnet; `security`: Opus; others none | the `economy` preset's values |
| Personal account `max_projects` | 0 | until self-service opens (owner question 3) |

## Open questions for the owner

Only what the nine decisions do not answer. Each is posted on #1328 with `needs:owner`.

1. **`access` — the GitHub App gains the account permission "Email addresses: Read-only".** An invite is bound to
   an email, and GitHub gives a verified address only through `GET /user/emails`, which needs that permission
   (asked of each person at sign-in, never of a repository). **Recommendation: approve.** Alternative: a separate
   GitHub OAuth App for sign-in with `user:email` (one more client and secret per environment to keep). Without
   either, GitHub sign-in cannot accept an invite and only Google works until GitLab arrives.
2. **`legal` — the consent text a member accepts when offering a runner on a subscription.** Draft (ru, the
   reference): «Вы подключаете свой раннер к проекту «…». Задачи, назначенные вам, будут выполняться на вашей
   машине и расходовать лимиты вашей подписки Claude. Раннер запускает работу только после вашего действия или в
   окне автоочереди, которое вы открыли. Вы можете приостановить или отозвать доступ в любой момент. Использование
   личной подписки для командной работы — ваша ответственность по условиям Anthropic.» **Recommendation: approve
   this wording** for the invite-only period (you and people you invite); a legal review of it is part of #1331's
   check before anyone outside that circle sees it.
3. **`scope` — may an invited member create their own projects in their personal account now?** Decision 3 gives
   every member an account of their own for their runner. **Recommendation: no for now** (`max_projects = 0`):
   own projects for invited people is self-service by another door, which you chose to open later, with
   customers. The operator can raise the limit for one person on request.

## Consequences

- T-3 of ADR 0008 is replaced by M-1…M-5; ADR 0008's `users`, `invites` and `auth_states` rows are read with
  "Data model delta"; its `member` actor becomes project-scoped; its D3 sentence is replaced by "Revised D3".
- `team-config/v1` gains two additive members; the fixtures and the plugin's lock move with them (M-8).
- Member capacity needs the console tracker (#437), the console gate (`gate_source = 'console'`, 2-C) and per-job
  repository tokens (3b): a project still on the GitHub gate can have members and approvers, but no member runner
  in a verdict role, and no member runner at all before 3b.
- The claim statement gains its first cross-account term. It is the riskiest change of the epic and is built as
  one fragment with its own three-account spec (M-9), not spread over callers.
- The house team is unchanged: with no member, or none online, every job runs as today.
- `CLAUDE.md` gains its rule bullets slice by slice (identity and linking with M-2/M-4; the member scope with M-6;
  grants and the claim with M-9; assignments with M-12), not with this ADR.
- Accepted and recorded: self-review by one person holding two roles, a reported model that is not proven, and a
  member host that can keep what it cloned (RR18, RR19).

## Not yet

- Paid third-party capacity (#1331); payments, plans and final seat numbers (#1332).
- Self-service sign-up; merging two users; SSO/SAML; self-managed GitLab or other providers (on request).
- Email (invites are links; notifications are push).
- A store for `test` secrets and what `maintain` receives.
- A hardware- or provider-attested model identity.
- Per-member working calendars; the auto-queue window is the only schedule.

## References

- #1328 (epic, the clarification and the `/approve` of 2026-12-09), #1329 (this ADR), #1327 (decision log), #1331
  (paid capacity, deferred), #1332 (pricing), #1321 («Ждут вас»), #437 (cutover), #446 (2-C, role keys and
  verdicts), #309.
- ADR 0006 "Role keys and the gate" and its #1102 amendment; ADR 0008 decisions 2, 3, 5, 6, 7, 8, 10, 12; ADR 0009
  decisions 2, 3, 6, 7, 10; ADR 0010 decisions 4 and 6.
- Migrations 0018 (accounts), 0021/0023/0024 (runners, role keys), 0028 (pause), 0036/0046 (project scope, D3),
  0037 (intents), 0055 (verdicts).
- `docs/security/309-threat-model.md` C13, RR18–RR23.
