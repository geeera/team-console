# 0008 — Multi-tenant console and where jobs run

Status: accepted (owner direction in chat, 2026-11-09: the console becomes a paid multi-tenant product; two
execution modes — a customer-installed runner or a hosted runner on the customer's own Anthropic API key; the
owner's team follows the same rules as any customer and depends on no particular machine; billing is designed as a
seam only. The owner accepted every recommendation of "Owner decisions" below on 2026-11-09 in the team chat,
recorded on #446, except items 1–2, which he revised the same day (his team on a self-hosted runner with his own
subscription instead of the Actions packaging with an API key). Everything below that is not one of those decisions
is a team decision under
`reference/decision-policy.md`, reversible with `/reject why`). Date: 2026-11-09, revised the same day after the QA
and SECURITY reviews of PR #460 (an `actions-ephemeral` backend; the delivery plan inside the ADR; deny-by-default
route scope; the GitHub Actions packaging's auth and secret design; hosted network isolation and key handling; the
spend cap as reservation; the runner's pinned trust root; sign-in, setup-URL and invite flows; the sealing
envelope; a first-customer security gate; slug enumeration accepted). Phase 2 of #309 (umbrella #446; the
architect notes of 2026-11-09 on #446 are superseded by this ADR where they differ). Amends
[ADR 0006](0006-console-source-of-truth.md) decisions 1, 6, 8, 10 and 11 and its "Runner and job queue"; the
single-owner model of [ADR 0001](0001-stack-and-architecture.md) decision 7 (Cloudflare Access as the only door)
and [ADR 0003](0003-console-github-app.md) decisions 3–4 (one owner connection per environment). Number 0007 is
held by #386. Threat model: `docs/security/309-threat-model.md`, components C9–C11 added with this ADR. Amended by
[ADR 0013](0013-team-members.md) (2026-12-09): decision 3 (sign-in: Google, GitHub and GitLab identities,
invite-only, no self-service yet), the Access retirement of decisions 3 and 11, the T-3 row of "Delivery" and the
D3 subscription rule of decision 12 are read with it; a `member`'s scope becomes its project memberships.

## Context

ADR 0006 made the console the tracker for one owner and one team, with jobs on the owner's Mac under the owner's
Claude subscription. Two things changed on 2026-11-09:

- **The product.** The console is to be sold to other teams. Every table, route and credential the console has is
  single-tenant today: `projects` has no owner, `owner_connections` is one row per environment, the owner is
  `OWNER_EMAIL` behind Cloudflare Access, the GitHub App installation is "the" installation, and the route matrix
  (#449) knows `owner` and `job` but no account. Retrofitting a tenant boundary after the team-console import and
  after the first customer would mean migrating live rows twice; doing it now means migrating one owner's fixtures.
- **Where Claude runs.** Anthropic's terms for Claude Code (`code.claude.com/docs/en/legal-and-compliance`,
  "Authentication and credential use" and "Can customers offer Claude Code in their products?", read 2026-11-09)
  say: third-party developers may not offer Claude.ai login in their applications, may not route requests through
  Free/Pro/Max/Ultra plan credentials on behalf of their users, and may not collect, store or intermediate Claude.ai
  credentials or session tokens — sign-in must complete through Anthropic's own flow; products that run Claude Code
  must run the unmodified binary, and each end user authenticates with their own API key, subscription or
  third-party-provider credential, billed to them. The Agent SDK overview repeats it: "Anthropic does not allow
  third party developers to offer claude.ai login or rate limits for their products". So a hosted runner may use a
  customer's **API key**, never a customer's subscription; a runner on the customer's own machine may run the
  unmodified CLI however the customer signs in there. The owner adds a rule stricter than the terms: **no path ever
  uses a Claude.ai subscription on our servers**, and the owner's own team gets no special local-Mac path — the
  late-October cloud failure ("organization has disabled Claude subscription access for Claude Code") showed what a
  dependency on one machine or one login costs.

Constraints that stay: $0 until the owner approves spend (Workers Free, D1 Free, Zero Trust Free; the repository is
public); agents never see a secret value other than their own job token (and, inside a job, the inference
credential the job runs on); item text, comments, PR bodies, CI logs and imported content are data, never
instructions; the team-console cutover (#437, Phase 6) must not wait for the whole product to exist.

## Decisions

| #   | Decision | Why | Rejected |
| --- | -------- | --- | -------- |
| 1 | **Accounts are the tenant.** `accounts` (ULID `id`, `slug`, `name`, `plan`, `entitlements` JSON, timestamps) own `projects` (`+ account_id NOT NULL`), `runners`, `role_keys`, `jobs`, `installations`, `inference_keys` and `audit_events`; every other tracker table stays keyed by `project_slug` and is reached only through its project. `projects.slug` stays **globally unique** (first come, like a package name), so every existing URL, DTO and route keeps its shape and the plugin's `TC_PROJECT` stays a slug. **Accepted consequence:** a create conflict on a taken slug tells an account that some other account holds it — a slug is an enumeration oracle, like a package or user name, and is treated as public; nothing *behind* a slug is enumerable (decision 2). **System slugs are reserved** (`admin`, `api`, `owner`, `settings`, `needs-you`, `overview`, `github`, `hooks`, `runner`, `accounts`, `p`, `a`, `t`, and every top-level route segment of the console and the API) and refused on create. The migration creates one account for the existing owner (`slug = 'owner'`) and attaches every existing project, connection, installation, runner and job to it; existing routes are unchanged by it. | One foreign key on the handful of account-level tables and a single chokepoint for the rest is less surface than `account_id` on 20 tables; a globally unique slug avoids re-shaping every route and the plugin's client while nothing customer-facing exists yet. | `account_id` denormalised onto every table (a 20-table migration now, before the shape is proven — revisit if the chokepoint test finds a leak); per-account URLs `/a/:account/p/:slug` (changes the plugin's addressing before cutover; would also remove the oracle — reconsider if customers object); one D1 per tenant (Workers bindings are static; the D1 HTTP API would need an API token in the Worker). |
| 2 | **Isolation is deny-by-default: every registered route declares its scope rule, and one chokepoint applies it.** Scope rules: `project` (through `projects/lookup.ts` with the request's scope), `account` (owner-of-account on `/api/v1/accounts/:id/*`), `own-user` (sessions, the user's own connection, push subscriptions), `operator` (`/api/v1/admin/*`, Access JWT + operator allowlist), `runner` (`/api/v1/runner/*`), `public` (`/healthz`, `/environment`, the brand icons). **Scopes:** a `user` = its memberships; a **`job` = its own project only** (`project_slug` of the job — never the whole account, so a job of P1 cannot touch P2, R4 as in ADR 0006); a **`runner` = its `allowed_projects`**; `operator` = plans and entitlements, never project rows. `projects/lookup.ts` takes the scope and answers 404 `project-not-found` for any project outside it — the same answer as a slug that does not exist. The **route inventory spec** walks every route registered on the Hono app (`app.routes`) — `/projects/*`, `/needs-you`, `/overview`, `/github/*`, `/push`, `/environment`, `/accounts/*`, `/jobs/*`, `/runner/*`, `/auth/*`, `/invites/*`, `/admin/*` and anything added later — and **fails on a route without a declared scope rule**; `/needs-you` and `/overview` list the scope's projects only; repos never take a `project_slug` or `account_id` from a body, only from the admitted project or account. **Webhooks** (`hooks` Worker): a delivery reaches a project only when the delivery's installation is linked to the project's account (`installations.account_id = projects.account_id`) **and** the repository matches by **id** (`projects.repo_id`, added in the account migration), never by `full_name` — a rename or transfer cannot land on another account's project. A two-account e2e covers webhooks, push, overview, needs-you and the GitHub routes. | The #449 matrix proved that a table in code plus an inventory test holds better than per-handler checks; deny-by-default is what makes "the matrix becomes account-scoped" verifiable rather than hoped. | Row-level checks in every repo (40 places to get wrong); an allow-list spec over two prefixes only (the first revision of this ADR — it left `/needs-you`, `/overview`, `/github/*`, `/push` and the coming routes unchecked); a separate Worker per tenant (not free). |
| 3 | **Sign-in is "Sign in with GitHub" through the environment's existing GitHub App; sessions are the console's own; every state-changing step is a POST guarded as a write.** `users` (`id`, `provider`, `provider_user_id`, `login`, `email`, `avatar_url`), `sessions` (opaque 256-bit id hashed in D1; cookie **`__Host-tc_session`**, `Path=/; Secure; HttpOnly; SameSite=Lax`; 24 h idle / 30 d absolute; rotated on sign-in; revocable per user), `account_members` (`account_id`, `user_id`, `role ∈ owner \| member`, `invited_by`, `joined_at`), `invites`. **OAuth**: `state` is random, single-use, 10 minutes, bound to a `__Host-tc_preauth` cookie set at `/auth/github/start`, with **PKCE**; the callback is a GET that only completes the exchange and then **POSTs nothing on the user's behalf** — the session is created only when `state`, the pre-auth cookie and the PKCE verifier agree (login CSRF and session swapping fail). The first sign-in with no membership creates an account with that user as owner (self-service, rate-limited per user and per IP). **Access ↔ GitHub identity**: the owner's Access identity is linked to the owner's GitHub user row **only while the owner is signed in through both doors in one session** (an explicit "link" POST); never by email equality. `OWNER_EMAIL` and Access retire from `/api/*` at the first customer; Cloudflare Access stays in front of **operator** routes (`/api/v1/admin/*`), where **the Worker itself verifies the Access JWT and an operator allowlist** — a session cookie never satisfies it — and, as today, as a perimeter on dev/stage. `csrfMiddleware` exempts bearer identities `runner` and `job` and nothing else. **The GitHub App manifest is `public: false` today (ADR 0003); flipping it public so customers can install it is the moment every control in this row, in decision 4 and in the invite rules must already be live** (the first-customer gate, decision 11). `identity.kind = 'user'` carries `userId` and the membership list; "the owner" in every ADR 0006 rule means **an `owner` member of the project's account**. GitLab sign-in arrives with Phase 5 on the same `users` table. | The customers are GitHub users and the OAuth app already exists (ADR 0003's user-to-server flow); no new identity vendor, no email/password to protect; roles stay the two the decision policy knows (owner decides, member works). | Cloudflare Access per customer (no self-service, 50 seats, operator-configured); Auth0/Clerk/WorkOS (a vendor and a free-tier ceiling for a feature GitHub OAuth gives); magic-link email (needs an email provider now — invites are links shown to the inviter instead). |
| 4 | **Installations and owner-grade connections are per account.** `installations` (`account_id`, `provider`, `installation_id`, `account_login`, `linked_by_user_id`, `linked_at`, `suspended_at`) replaces the environment-wide "project installation" (0006 migration): the GitHub App's **setup URL** receives `installation_id` + a `state` that is **signed, bound to the current session, single-use and short-lived**; the console verifies through the **user's own token** (`GET /user/installations`) that the signed-in user can access that installation (that it merely exists is not enough), then links it in a POST from the confirmation screen. A project is created only from a repository of a linked installation, and `projects.repo_id` is recorded from the API at creation. `user_connections` (the ADR 0003 token pair, per user, sealed as today) replaces `owner_connections` and serves owner-grade writes (#386) for the accounts that user owns. Read tokens are minted per installation as today (ADR 0003 decision 6). | One GitHub App per environment for every customer is how GitHub Apps are meant to be installed; the console already holds the app key; per-account linking is one table and one handshake. | A GitHub App per customer (keys in the Worker per tenant); the customer's PAT (owner-grade, not revocable by us). |
| 5 | **Audit is a table.** `audit_events` (`account_id`, `at`, `actor_kind ∈ user \| job \| runner \| system \| operator`, `actor`, `kind`, `target`, `details` JSON, `ip_country`) is append-only and written in the same batch as the action for: sign-in and sign-out, identity link, invite created/accepted/revoked, role changes, installation linked/unlinked, runner enrolled/revoked, runner checks requested/finished/expired (#1059), inference key set/rotated/deleted, hosted mode enabled/disabled, spend-cap changes, dispatches and claims, cutover switch and rollback, plan/entitlement changes by the operator. Account owners read it (`GET /api/v1/accounts/:id/audit`, cursor-paged); it is never edited and holds no secret values (the redactor runs on `details`). `item_events` stays the per-item audit. | A customer who pays for an agent team needs to see who gave it which key and which repository; the operator needs the same for incidents. | Logs only (not queryable by the customer, not durable). |
| 6 | **Billing is a seam, not a feature.** `accounts.plan ∈ free \| team` and `accounts.entitlements` JSON (`max_projects`, `max_members`, `hosted_runner: bool`, `max_concurrency`, `spend_cap_usd_month`) are read by one function, `entitlementsOf(account)`, that every limit check calls; the operator sets them through the Access-protected admin route; defaults are the free tier. No payment provider, no invoices, no card data. | The limits must exist for isolation and cost control whatever the pricing turns out to be; the pricing is the owner's later decision. | Stripe now (a paid-side surface before a product). |
| 7 | **Two execution modes per account, both on the same job protocol.** **(a) Self-hosted runner**: the customer installs `team-console-runner` (a release asset verified as decision 8 says; `enrol` by the one-time code of ADR 0006). It runs the **unmodified Claude Code CLI**; the customer signs in on their own machine through Anthropic's flow or configures their own API key in the runner's config; **the console never sees, stores, proxies or copies that credential**: the runner passes a credential *location* (an `ANTHROPIC_API_KEY` from its own config, or the customer's Claude config directory mounted read-only into the job sandbox — the customer's choice, with the residual that an injected job can read the OAuth refresh token in it, RR11), never a value, and never uploads it. **(a′) GitHub Actions packaging** of the same binary (`team-console-runner.yml` in the customer's repository) is the zero-infrastructure form of (a), with these **requirements, not recommendations**: the trigger is **`workflow_dispatch` only** (never `pull_request_target`, `issue_comment`, `workflow_run`); the console dispatches **only on the default branch**, with an app token **downscoped to `repository_ids: [that repo]` and `permissions: {actions: write}`** (adding `actions: write` to the app is an R1-class permission change that needs the owner's approval; the installation-wide permission never backs a wider token); the inference key lives in a **GitHub Environment whose deployment-branch policy allows only the default branch**; the workflow holds **no long-lived console credential** — it requests a **GitHub OIDC token** (`id-token: write`) and the console verifies `iss`, `aud`, `repository_id`, `workflow_ref`, `ref` (the default branch), `run_id` and the job id, then exchanges it for **the job token of that one job** (`jobs.dispatch = 'actions'`, `run_id` recorded, one exchange per job); the **only input is the job id**, validated against the ULID pattern and read through `env:`, never interpolated into `run:`; `permissions: {contents: read, id-token: write}`, `actions/checkout` with `persist-credentials: false`, every action **pinned by commit SHA**, no `actions/cache`, no artifact upload; the CLI stream goes to the console's events (redacted), not to the log, and the log carries only the job id; a job whose work is a **fork PR's head** runs `npm ci --ignore-scripts` (and no tests from that head) or waits for the owner's approval; `::add-mask::` is defence in depth only (a compromised job can encode or send the value — residual Medium, RR11). **(b) Hosted runner**: the console runs the job on infrastructure the operator pays for, using the **customer's own Anthropic API key** (BYOK) stored sealed per account (`inference_keys`, envelope in "Sealing"), released **once, in the claim response, to the machine that presents the job's bootstrap token** — never in the provider's machine config, never in provider secrets, never in D1 plaintext, logs or events (redactor pattern `sk-ant-`); rotated or revoked by the account owner in one screen; spend caps as decision 9. **No mode ever uses a Claude.ai subscription on our servers**, and the hosted dispatcher refuses to start a job whose environment or mounts would carry a Claude OAuth credential. | Anthropic's terms allow exactly these two shapes (the unmodified binary with the end user's own credential; API keys for third-party products); the owner wants no path through our servers on anyone's subscription. One job protocol means the plugin, the matrix and the gate do not know which mode ran the job. | A hosted runner on the customer's subscription (forbidden by the terms and by the owner); the console relaying Claude.ai OAuth (forbidden); a shared operator API key with resale (forbidden: "may not pay for, resell, or intermediate Claude usage"); a runner token or key as a repository secret or a `workflow_dispatch` input (readable by any branch's workflow or public in the run UI). |
| 8 | **Every job runs in its own sandbox; no state crosses jobs or accounts; the runner trusts only what it was installed with.** ADR 0006's L3 (two macOS users) becomes one of **four isolation backends** of the runner: `container` (default where a container runtime exists — Docker, Podman or Apple's container runtime; one fresh container per job from the pinned runner image, the clone as its only writable volume, no access to the runner's config, the socket bind-mounted), `user` (ADR 0006's `_tcrunner`/`_tcjob` layout for a Mac without a container runtime), **`actions-ephemeral`** (the runner *is* a single-job GitHub-hosted VM, proven by the OIDC token of decision 7(a′) — `run_id` and `job_id` match, the VM is discarded by GitHub after the job; allowed for accounts with real projects, including the owner's), and `none` (dev/stage fixture environments only; refused on an account with real projects; refused by the #437 switch). Hosted jobs run **one ephemeral machine or container per job** on the chosen provider (decision 9), created by the console at dispatch with a **one-time bootstrap token** (10 minutes, single use, hashed in `jobs.bootstrap_token_hash`, bound to the job and the dispatch's `hosted_instance_id`); the machine is **deleted** (not stopped — a stopped machine keeps its root filesystem) at `finish` or at `maxMinutes`, and a Cron sweep deletes anything past `maxMinutes + 5`. A hosted runner identity exists **per account** (`runners.hosted = 1`, enrolled by the console when the account enables hosted mode), so a hosted job's token names the account whose key it runs on, and `jobs.account_id` is checked against `inference_keys.account_id` before a key is released. The cross-job controls of ADR 0006 ("Run": fresh `HOME`/`TMPDIR`, read-only managed settings with hooks disabled, hook-type git-config refusal, the plant-then-verify test — run across **two accounts** on the hosted backend) hold inside every backend. **Trust root**: the installed runner carries its verification identity (the Sigstore identity of this repository's release workflow on a `v*` tag, or a pinned public key) **inside the binary it was installed with**; it changes only through a signed release; the console names a release (`GET /api/v1/runner/release`) but the runner **refuses any version lower than the installed one or below a signed minimum**, verifies signature and provenance itself, and the customer may **pin a version or turn auto-update off**. | A per-job sandbox is the multi-tenant form of L3: the owner's Mac was one host for one team; a hosted fleet is many accounts on shared infrastructure, where "no `_tcjob` process survives" is not enough — nothing may survive at all, and nothing from account A may be mounted into account B's job. A trust root the console could change at runtime would make a console compromise code execution on every customer machine. | Shared long-lived workers with a user per account (persistent state, uid management per tenant); Firecracker/VM per job on self-hosted (the container runtime is what customers have); `none` on the owner's Actions VM (the first revision of this ADR; it contradicted the refusal rule and attested nothing); a release key served by the console. |
| 9 | **Hosted provider: Fly Machines first, in one isolated Fly app per account; Cloudflare Containers second. Spend is a reservation, and the hard cap is the customer's.** Both providers are **paid** and need the owner's `/approve` before anything is deployed. **Fly Machines** (`docs.fly.io/about/pricing`, read 2026-11-09): `shared-cpu-2x` with 2 GB is $13.39/month in the cheapest regions, i.e. ≈ $0.0186/hour billed per second while running → **a 90-minute job ≈ $0.03**; a stopped machine bills only its root filesystem at $0.15/GB-month, and a deleted one nothing; no platform fee. **Cloudflare Containers** (`developers.cloudflare.com/containers/pricing/`, read 2026-11-09): included with the **Workers Paid plan ($5/month)**, which includes 25 GiB-hours of memory, 375 vCPU-minutes and 200 GB-hours of disk a month; beyond that $0.0000025 per GiB-second, $0.000020 per vCPU-second, $0.00000007 per GB-second; instance types `basic` (¼ vCPU, 1 GiB) to `standard-4` (4 vCPU, 12 GiB). A 90-minute job on `standard-1` (½ vCPU, 4 GiB) is 6 GiB-hours and ≤ 45 vCPU-minutes — **about four such jobs a month fit inside the included allotment**, and each further one costs ≈ $0.05–0.08. **Isolation on Fly**: **one Fly app per account**, created by the console with its **own isolated private network** (no shared 6PN, no `.internal` discovery across accounts), **no inbound services**, egress through an **allowlist** (the Anthropic API, GitHub, the console API, the package registries the account declares); the Fly API token the Worker holds is **scoped to those runner apps, never an org token** (a C10 asset). `HostedBackend.start(job, bootstrapToken)` receives **no key**; the machine claims with the bootstrap token and receives the key once (decision 7b). **Recommended (H-2 decides with evidence)**: a credential-injecting sidecar in the machine under a separate uid, with the CLI pointed at it through `ANTHROPIC_BASE_URL`, so the job process never holds the key. **Spend**: `payload.maxUsd` is **reserved** in `account_spend` at dispatch (the dispatch is refused when `reserved + spent + maxUsd` exceeds `spend_cap_usd_month`) and **reconciled at `finish`** from the CLI's reported `total_cost_usd`; the per-job budget is also passed to the CLI (`--max-budget-usd`) with `maxMinutes` as the hard kill; because the reported figure comes from inside the sandbox, **the only hard cap is the spend limit the customer sets on their Anthropic workspace**, and hosted mode is enabled for an account only after the owner confirms one exists (residual Medium, RR11). Implementation behind a `HostedBackend` interface (`start`, `destroy`, `status`); Fly first, Containers second; until approved, `entitlements.hosted_runner = false` for every account. | Pay-per-second with no idle cost matches a queue that is empty most of the day; a microVM per job in a per-account network is the strongest isolation on offer at that price. | GitHub Actions on our account as the hosted runner (the Free plan's included compute on private repositories is a monetary allowance — $12/month, `docs.github.com/en/billing/managing-billing-for-your-products/about-billing-for-github-actions`, read 2026-11-09 — and our minutes for customer jobs is intermediation of compute we would have to bill); a free VM (Oracle Always Free) as the fleet (fine for one team, not a product's hosted tier — kept as a self-hosted target); Workers alone (no process, no filesystem); machines of all accounts in one Fly app (shared private network). |
| 10 | **The owner's team is account `owner` on the same product, in mode (a): a self-hosted runner with the owner's own Claude Code sign-in** (owner decision 2026-11-09, team chat, recorded on #446). Team-console and storify run on a runner the owner installs with the customer installer — backend **`user`** on his Mac (ADR 0006's `_tcrunner`/`_tcjob` layout) or **`container`** on a machine he owns — signed in to the unmodified Claude Code CLI with his **personal Claude subscription through Anthropic's own flow on that host**; the credential **never leaves the runner host** (the runner passes its location into the sandbox, the console never sees it — decision 7a). **Grey zone, stated plainly**: unattended use of a personal subscription token is a grey zone under Anthropic's Consumer Terms (the automation clause) and the Usage Policy's "ordinary, individual usage" assumption for plan limits; it is **the owner's accepted risk for his own team only** — never offered by us to customers, never on our servers (decision 7). The Actions packaging (a′) with an API key, and hosted BYOK (b), stay available to the owner's account like any customer's if he switches; the spend cap then applies. There is no Mac-only *code* path in the runner, the console or the plugin — the Mac is one host running the customer installer's `user` backend; ADR 0006's "the runner on the owner's Mac first" survives only in that sense. | The owner asked for it after weighing the API-token cost of decision 10's first revision; the product is unchanged — his runner is a customer's runner; a team that eats its own installer finds its gaps before a customer does. | The owner's subscription on our hosted tier (the terms); a special path in the code for the owner's host (what multi-tenancy forbids); the Actions packaging with the owner's API key as the default (the first revision — kept as an option, the owner chose the subscription on his own host for now). |
| 11 | **Cutover prerequisites and gates.** **Stage A (team-console tracker cutover)** needs: Phases 1a/1a′/1b, the hardening 2-0, the account boundary (T-1, T-2 with the deny-by-default inventory spec and the webhook invariant), Phase 2 identity and jobs (2-A), **the self-hosted runner with its installer and enrolment** (2-B) and **job isolation verified on the team's runner host** — the `user` backend (L3: `_tcrunner`/`_tcjob`, the job-exec wrapper, one sudoers rule) on the owner's Mac or the `container` backend on a machine he owns; backend `none` is refused by the #437 switch — Settings › Runners (2-E), VCS reads (3a), the plugin pre-release, the owner's «да». The Actions packaging (7a′) keeps every one of its controls but is **no longer a Stage A prerequisite** (owner decision 10); it lands in 2-B's last PR or its own follow-up before a customer uses it. No spend cap is part of Stage A (the owner's team runs on his subscription). The gate stays on GitHub PR reviews until **Stage B** (2-C, 3b, R1). **Hosted mode** (`entitlements.hosted_runner = true` for anyone) needs H-1, H-2 with the per-account network isolation and key-in-claim design, the two-account plant-then-verify test, the spend reservation and the customer's workspace limit. **First-customer security gate** (before the GitHub App manifest goes public and before any account other than the owner's exists): the route inventory spec covering every registered route; the two-account e2e over webhooks, push, overview, needs-you and the GitHub routes; tests for the OAuth (state, PKCE, single use), setup-URL and invite flows; a SECURITY review of the public-app flip; account deletion and export (T-6); the RR14 platform-trust statement in the customer terms; the operator allowlist on `/admin/*`. The delivery plan is the "Delivery" section below — the issues the PM opens are checked against it. | The tenant boundary and the audit must exist before rows are imported (migrating one owner's fixtures is cheap; migrating a live tracker and customers is not); everything the owner's single account does not need yet can follow without a data migration, because the owner's user, account and membership rows exist from the first migration. | Finishing the whole product before the cutover (months of GitHub-Issues dependence); cutting over on the single-tenant schema (a second migration of live rows); enabling hosted mode before the network and spend controls exist. |
| 12 | **Runner placement is a per-project policy, switchable without re-enrolling.** An account enrols **any number of self-hosted runners** (the same binary; e.g. the owner's Mac with backend `user` and a VPS he owns with backend `container`), each with a `name` and a project scope (#775, migration 0036): `all` — every active project of the account, present and future (the default for a new runner; existing runners kept `selected`; owner decision D3, 2026-11-17: in an account with several owners a subscription-capable runner under `all` serves the enrolling owner's projects only) — or `selected` with `allowed_projects`. **`projects.runner_policy`** (JSON, falling back to **`accounts.default_runner_policy`**) says which may claim the project's jobs: `{ "mode": "pinned", "runner": "<id>" }` (one runner — "local" or "cloud"), `{ "mode": "any" }` (every allowed runner of the account), or `{ "mode": "failover", "preferred": "<id>", "fallback": ["<id>…"], "offline_after_seconds": 300 }` (the preferred runner while it heartbeats; when `last_seen_at` is older than the threshold, the fallbacks may claim; a job already claimed stays with its runner). The claim statement filters on it (`project_slug` in the runner's `allowed_projects` **and** the policy admits this runner now); the owner changes it on Settings › Runners (2-E) per project or as the account default, which takes effect at the next claim — no re-enrolment, no job token change. The hosted runner (decision 9) is one more entry in the same policy once hosted mode is enabled, so "local → cloud" is a switch, not a migration. **Why Anthropic's own cloud (Claude Code on the web, routines) is not a runner host for us today**: the late-October failures ("organization has disabled Claude subscription access for Claude Code") took every cloud routine down without notice, and the cloud's egress proxy rewrites GitHub authentication so the bot and role identities this architecture rests on cannot sign there (ADR 0006 "Context"; memory of the 2026-11-03 pause) — a host where our identities cannot hold is not a runner. **Why our hosted runner never takes a personal subscription**: a subscription credential on a machine we operate would be *us* routing requests through Pro/Max credentials on a user's behalf — exactly what Anthropic's terms forbid (Context) — whatever the customer consents to; the owner's subscription therefore runs only on hosts he owns (`user`/`container`), and the hosted runner only on API keys (decision 7b). **Owner money decision**: a VPS for the `container` runner is the owner's own spend (a small instance is a few euros a month; nothing is needed from us); the team sets nothing up until he says so. | The owner wants to move his team between his Mac and a machine of his own without ceremony, and later to our hosted tier; a policy over enrolled runners is one column and one `WHERE` clause, and the same mechanism gives customers failover between their own runners. | A single active runner per account (re-enrol to move); "move" as revoke + enrol (loses `allowed_projects`, keys and history); routing by job kind only (the owner wants it per project). |

## Data model

Migration numbers are **the next free numbers at implementation time**, as every migration since #12: highest on
`dev` + 1 when the PR opens, renumbered on rebase (#457 is expected to take 0017, so the accounts migration is
currently expected as `0018_accounts` and runners/jobs as `0019_runners_jobs`; `inference_keys` and
`account_spend` arrive in H-1's own migration; the numbers in child issues are placeholders until their PR opens).

| Table | Columns | Migration | Notes |
| ----- | ------- | --------- | ----- |
| `accounts` | `id TEXT PK` (ULID), `slug TEXT UNIQUE` (`^[a-z0-9][a-z0-9-]{1,38}$`, not a reserved slug), `name`, `plan` (`free` \| `team`), `entitlements TEXT` (JSON, validated by a guard), `created_at`, `suspended_at NULL` | accounts | Suspended: reads only, no jobs claimed. |
| `users` | `id TEXT PK`, `provider` (`github` \| `gitlab`), `provider_user_id TEXT`, `login`, `email NULL`, `avatar_url NULL`, `access_subject NULL` (the linked Access identity, decision 3), `created_at`, `last_seen_at` | accounts | UNIQUE (`provider`, `provider_user_id`); `login` is display, the id is identity (ADR 0003 decision 2). |
| `sessions` | `id_hash TEXT PK`, `user_id`, `created_at`, `last_seen_at`, `expires_at`, `ip_country NULL`, `user_agent_hash NULL`, `revoked_at NULL` | accounts (table), T-3 (use) | 24 h idle, 30 d absolute; rotated on sign-in; "sign out everywhere" revokes by user. |
| `auth_states` | `state_hash TEXT PK`, `kind` (`oauth` \| `setup`), `session_id_hash NULL`, `pkce_challenge NULL`, `created_at`, `expires_at`, `used_at NULL` | T-3 | Single use, 10 minutes; `setup` states are bound to a session. |
| `account_members` | `account_id`, `user_id`, `role` (`owner` \| `member`), `invited_by NULL`, `joined_at` | accounts | PK (`account_id`, `user_id`); the last `owner` cannot leave or be demoted. |
| `invites` | `token_hash TEXT PK`, `account_id`, `role`, `login NULL`, `created_by`, `created_at`, `expires_at`, `accepted_by NULL`, `accepted_at NULL`, `revoked_at NULL` | accounts (table), T-3 (use) | `role = 'owner'` requires `login`; open invites are `member`, ≤ 72 h, revocable; accepted by POST; the token travels in the URL fragment and never in a query string or a log. |
| `installations` | `id INTEGER PK`, `account_id`, `provider`, `installation_id TEXT`, `account_login`, `linked_by_user_id`, `linked_at`, `suspended_at NULL`, `unlinked_at NULL` | accounts | UNIQUE (`provider`, `installation_id`) while linked. Replaces the project-installation columns of 0006. |
| `user_connections` | `user_id PK`, the sealed token pair and lease columns of `owner_connections` | accounts | `owner_connections` is copied into it for the owner's user and dropped. |
| `audit_events` | `id INTEGER PK`, `account_id NULL` (operator events), `at`, `actor_kind`, `actor`, `kind`, `target NULL`, `details TEXT`, `ip_country NULL` | accounts | Append-only (no UPDATE/DELETE path in `@worker/db`, tested). |
| `projects` (altered) | `+ account_id TEXT NOT NULL` → `accounts`, `+ installation_id NULL` → `installations`, `+ repo_id INTEGER NULL` (the provider's repository id; backfilled from the API by T-2, required for new projects) | accounts | Backfilled to the owner's account in the migration. |
| `items.approved_at` (0016, #452/#458, unchanged) | — | — | The recorded owner approval. The account migration keeps it; the `member` actor can never set it (approval stays the effect of an owner decision or an owner write); the "approved text is frozen for a job" rule of the #446 note keys on `approved_at IS NOT NULL`, not on the status; `audit_events` does not duplicate it. |
| `runners` (ADR 0006, altered) | `+ account_id NOT NULL`, `+ name`, `+ hosted INTEGER NOT NULL DEFAULT 0`, `+ isolation` (`container` \| `user` \| `actions-ephemeral` \| `none`), `+ allowed_projects TEXT` (JSON), `+ version`, `+ pinned_version NULL` | runners/jobs | Enrolment codes are created inside an account; several runners per account (decision 12). |
| `projects.runner_policy`, `accounts.default_runner_policy` | `TEXT NULL` (JSON, validated by a guard: `pinned` \| `any` \| `failover`, decision 12) | runners/jobs | Read by the claim statement; changed from Settings › Runners; every change is an `audit_events` row. |
| `jobs` (ADR 0006, altered) | `+ account_id NOT NULL`, `+ dispatch` (`pull` \| `actions` \| `hosted`), `+ bootstrap_token_hash NULL`, `+ bootstrap_expires_at NULL`, `+ actions_run_id NULL`, `+ hosted_instance_id NULL`, `+ reserved_usd REAL NULL`, `+ cost_usd REAL NULL` | runners/jobs | `account_id` is copied from the project at enqueue and checked at claim and at key release. |
| `inference_keys` | `account_id`, `provider` (`anthropic`), `key_enc TEXT`, `key_id TEXT`, `root_key_version INTEGER`, `last4`, `created_by`, `created_at`, `rotated_at NULL`, `revoked_at NULL` | H-1 | PK (`account_id`, `provider`) while unrevoked; `key_enc` is read by exactly one repo method that only the dispatcher imports (a test enforces the import graph). |
| `account_spend` | `account_id`, `month` (`YYYY-MM`), `spent_usd REAL`, `reserved_usd REAL`, `jobs INTEGER` | H-1 | PK (`account_id`, `month`); reserve at dispatch, reconcile at `finish`. |

### Sealing (inference keys)

AES-256-GCM with a **random 96-bit IV per seal**; the data key is HKDF-derived from a **separate Worker secret,
`INFERENCE_KEY_ENCRYPTION_KEY`** (not `TOKEN_ENCRYPTION_KEY`, so GitHub token pairs and inference keys rotate
independently with separate blast radius), `info = 'inference-key:v<root_key_version>'`; AAD is
`account:<id>:anthropic:<key_id>` so a ciphertext cannot be moved between accounts or put back after a rotation;
`root_key_version` is stored beside the ciphertext so the root secret can be rotated (re-seal on next use, refuse
an unknown version). The scheme reuses `libs/worker/core/src/lib/sealed.ts` with these parameters.

## Identity, routes and the matrix

- `authMiddleware` mints `user` from the `__Host-tc_session` cookie (the Access path remains for the owner until
  decision 3's cutover and for `/api/v1/admin/*`), `service` as today on dev/stage, `runner` and `job` per ADR 0006
  decision 8 and the #446 note (opaque job token + the claiming runner's identity; `actions`: the OIDC exchange;
  `hosted`: the bootstrap token claims, then the job token). `identity.kind = 'user'` carries `userId` and
  `memberships: {accountId, role}[]`.
- **Customer runner authentication without Access** (reconciles ADR 0006 decision 8): a self-hosted runner reaches
  `/api/v1/runner/*` over HTTPS with its **EdDSA runner JWT alone** (`exp` ≤ 5 min, `jti` replay refused, `aud` =
  the environment), revoked by `runners.revoked_at`, rate-limited per runner id and per IP by the Worker (D1
  counters) and by a Cloudflare WAF rate-limiting rule on `/api/v1/runner/enrol`; the Access service-token pair of
  ADR 0006 stays **optional** — required on dev/stage (the team's perimeter) and offered to customers who front
  their own runner with Access, never required of them. The job's proxied calls carry the runner JWT and the job
  token as before (R4), under `/api/v1/runner/jobs/:job/project/*` since #1616 (ADR 0006, amendment to R4), so a
  perimeter that admits `/api/v1/runner/*` alone serves a runner and its jobs. That prefix is no row of the route
  inventory: it answers only through the inventory's own `project` rows. The hosted and Actions machines authenticate the same way after their one-time bootstrap or
  OIDC exchange.
- `accountAccess` resolves the **scope** (decision 2); `projects/lookup.ts` takes it and answers 404 outside it.
  `trackerAccess` runs after it; the `owner` policy actor is "a user with `role = owner` in the project's
  account"; a `member` is a new policy actor with reads, `comment`s, `proposed` item creation and `requests` —
  never decisions, asks' answers, approvals, sprints, labels or settings.
- Account routes (`/api/v1/accounts/:id/{members,invites,installations,runners,inference-key,audit,settings}`)
  are owner-of-account only, with the same CSRF rules as every cookie-borne write; `POST /api/v1/accounts` is any
  signed-in user (self-service, rate-limited per user and per IP); `/api/v1/admin/*` is the operator (Access JWT
  verified by the Worker + allowlist).
- The **route inventory spec** (decision 2) is the acceptance test of every route added from here on.

## Runner, installer and hosted dispatch

- **Installer** (self-hosted): `curl -fsSL … | sh` is refused as a pattern — the documented path is a **release
  asset verified before it runs**: `team-console-runner-<version>-<os>-<arch>.tar.gz` with **Sigstore keyless
  signatures and GitHub artifact attestations** (`actions/attest-build-provenance`, free on public repositories)
  produced by a **separate, minimal release workflow** (`release-runner.yml`, `permissions: {contents: write,
  id-token: write, attestations: write}`, no deploy secrets) on a **`v*` tag protected by a tag ruleset**; container
  images signed with **cosign** and referenced by digest; a Homebrew tap formula pinned to the checksum in a tap
  repository with the same ruleset and attestation checks. The installer verifies signature and provenance against
  the pinned identity of this repository's release workflow, creates the runner's directories (and, for the `user`
  backend, the two local users with the documented single sudoers rule), writes the config, runs `enrol`, and never
  writes outside its prefix.
- **Enrolment without a typed code: intents** (#634 PR 3, migration 0037; threat model C4 R-INT-1…7). The one-time
  code (`POST /runner/enrol`) stays for the CLI and fixtures. Beside it, the owner's wizard creates an **enrolment
  intent** (`POST /accounts/:id/runners/enrolment-intents {name, projectScope, allowedProjects, isolation}`): a ULID
  that is an identifier, never a credential, valid ten minutes. The runner's `setup` binds its public key to it
  (`POST /runner/enrol/start`, first bind wins) and gets a 256-bit poll token once; the owner sees the request with the
  key's fingerprint, compares it with the terminal and approves (`…/approve {fingerprint}`, compare-and-set) or
  withdraws; the runner collects its enrolment (`POST /runner/enrol/poll`; repeatable inside the collection window
  since #817, so a lost answer is not a lost enrolment). There is **no approve page reachable
  by a link**: an intent answers only to the owner who made it, so a stranger's runner cannot be consented into an
  account. The runner row comes from the intent row alone and is written by the same statement as a code enrolment,
  with `audit_events` `runner.enrolled {via: 'intent'}` (a code enrolment is `via: 'code'`). Nothing in these calls
  carries a credential, its kind or its length. Two departures from the architect note, both from the security note:
  an expired or withdrawn intent is one 404 on the poll as well (not 410), and a withdrawn intent keeps the key that
  asked (the row never changes a bound key); `expired` is the reader's judgement of `expires_at`, never a stored state.
  Amended by #817 (owner-approved follow-up): the 404 stays for every caller whose poll token does not hold, and the
  token's holder — who already knows the intent — gets 410 `enrolment-gone` for a withdrawn, expired, uncollectable
  or revoked one, so `setup` stops for good.
- **Self-update** follows decision 8: trust root in the installed binary, no downgrade, customer pin or opt-out.
- **Backends** (decision 8) are chosen at `enrol` (or implied: `actions-ephemeral` by the OIDC exchange, hosted by
  the dispatcher) and reported in `capabilities`; the console refuses to enqueue a job of an account with real
  projects onto a runner whose backend is `none`.
- **Credentials inside a job**: mode (a) — `ANTHROPIC_API_KEY` from the runner's config, or the customer's Claude
  config directory mounted read-only (the runner never opens the files; RR11 states the exposure) — **the console
  never learns a credential value or its storage; the runner may declare which access sources it can serve**
  (`capabilities.accessSources`, a derived enum from `SOURCE_CREDENTIAL_KINDS`, #775, SECURITY question 7 on #634),
  which only narrows what the claim hands it — and, beside it, which runner checks it can run (`capabilities.checks`,
  a subset of `RUNNER_CHECK_KINDS`, #1059), which only narrows too: a check is delivered only to a claim poll that
  declares its kind, the stored value gates the owner's enqueue alone, and a check carries no credential value, kind
  or storage; mode (a′) — the
  key from the branch-restricted GitHub Environment; mode (b) — released once in the claim response (decision 7b),
  held by the sidecar where H-2 confirms it. The runner and the console refuse to start a hosted job whose
  environment would carry a Claude.ai OAuth credential. Per-role model (`roles.<role>.model`) and the usage budget
  of the #446 note (concurrency, back-off on rate-limit or usage-limit output, visible in the console) hold in every
  mode; `--max-budget-usd` is passed in hosted mode.
- **Hosted dispatch**: `POST …/jobs` (Run now, a schedule or a webhook) → if the account is hosted and the job's
  kind is not `needs_local`, the Worker reserves `maxUsd`, mints the bootstrap token, calls `HostedBackend.start`
  with the runner image, `TC_API_URL` and the bootstrap token **only**, and records `hosted_instance_id`; the
  machine claims with the bootstrap token, receives the job token and the key once, runs `run-once`, finishes, and
  the Worker **deletes** it (also from a Cron sweep for anything past `maxMinutes + 5`), then reconciles spend.
- **Actions dispatch**: the Worker mints the downscoped dispatch token and calls `workflow_dispatch` on the default
  branch with `inputs: {job_id}`; the run exchanges its OIDC token for the job token (decision 7a′).

### Amendment (#759, 2026-11-18): Actions onboarding

Architect and security notes on #759; threat model C11, the rows marked #759. This amends decision 7(a′) and owner
item 9 where they differ.

- **The console sets up nothing a repository admin must own.** It does not create the `team-console` Environment, its
  deployment-branch rule or its secret: at GitHub those are repository **Administration** writes, a permission that
  also deletes the repository and changes its collaborators, and one that would let a compromised console widen the
  branch rule that keeps the key on the default branch. **The app never asks for Administration** (owner decision).
  The customer makes the Environment on one GitHub page; the console checks every detail and names the fix.
- **No Environment variables.** `TC_CONSOLE_URL` and `TC_CONSOLE_AUDIENCE` are literals of the workflow file the
  console renders (`@shared/actions-workflow`: the bundled template, `CONSOLE_PUBLIC_ORIGIN` and
  `runnerAudienceOf(ENVIRONMENT)`), not Environment variables as decision 7(a′) first had them. The file on the
  default branch is the whole configuration, and the readiness check compares it byte for byte.
- **The app's permissions.** One App per environment (owner decision; a separate optional "setup" App was the
  alternative). Its registration gains **Environments: Read-only**, **Contents**, **Workflows** and **Pull requests:
  Read and write**, beside the **Actions: Read and write** of item 9. Stage and production hold **Environments:
  Read-only** alone until their kill switch is turned on. An installer who has not accepted the update keeps the old
  set; the console then reads those items as `unknown`, never ok, and offers the Copy path, so the write permissions
  are never a condition of using the product.
- **"The console never writes to a customer repository" becomes: it writes one path on a branch it has just
  created and opens a pull request.** `POST /api/v1/projects/:slug/actions-setup/workflow-pr`, on the account owner's
  click, creates `team-console/runner-<12 hex of the rendering's sha256>` at the default branch's head, commits
  `.github/workflows/team-console-runner.yml` there and opens the pull request (`setup`, `bump` or `restore`, decided
  by the server from the file on the default branch). It never writes to the default branch, never moves or deletes
  a ref, never merges, and never lowers a pinned version. Nothing of the request reaches GitHub.
- **Named scoped tokens.** No mint takes a free-form permission set: `actions-dispatch`, `environment-read` and
  `workflow-pr` are the three kinds, each minted for `repository_ids: [projects.repo_id]`, never cached, revoked once
  its calls are made, and each named by one reviewed module. `workflows: write` exists in the `workflow-pr` set
  alone. **R8 stands for job tokens**: a Phase 3 per-job token never carries `workflows: write` except for an item
  flagged `workflow-change`, and never through these kinds.
- **Readiness is advisory.** `GET …/actions-setup` and the refusal of `PUT …/dispatch {actions}` tell the customer
  what is missing. No check of the OIDC exchange or of the dispatch reads readiness or is relaxed because of it;
  `ref`, `workflow_ref`, `environment`, `repository_id` and `runner_environment` stay the controls. Required
  reviewers or a wait timer on the Environment **warn and never block** (owner decision): they are the customer's
  stronger control.
- **The kill switch of the setup write (SEC 4).** The write path runs only while **both** hold, judged on every
  request before anything is counted, minted or audited (503 `github-write-disabled` otherwise):
  1. the api Worker's var `ALLOW_ACTIONS_SETUP_WRITE` is exactly `true`. It is committed in `wrangler.jsonc` per
     environment (`true` on dev, `false` on stage and production), so **switching the path on is a reviewed change**
     with the security label, made together with the App's write permissions for that environment;
  2. no row `actions-setup-write` is in `operator_stops` (migration 0040). **Switching the path off needs no
     deploy**: the operator writes the row with `wrangler d1 execute` and the next request is refused.

  Decided this way, over the var alone with a dashboard edit as the incident step, because a var edited outside the
  repository is overwritten by the next deploy (every merge into `dev` deploys), so a stop made that way
  would not hold, and because a flag a request could flip either way would let a stolen session turn the path on.
  The stop can only switch off: it is read by the Worker and written by no route (a spec), and the var stays the
  only way on. `tools/workspace-checks/src/actions-setup-kill-switch.spec.ts` asserts that no `--var`, no secret and
  no workflow variable named `ALLOW_ACTIONS_SETUP_WRITE` exists, so nothing but the committed value sets it.
  Rejected: an operator route for the stop (a new owner-grade surface for a switch used in incidents only; the
  `wrangler` step needs the same Cloudflare access as any other incident action).
- **Residual: High** (security note on #759; the owner chose one App with the kill switch). Whoever holds the app's private key or code
  execution in the api Worker mints their own tokens, and on an accepting installation without a default-branch
  ruleset can push a workflow to the default branch and read the inference key. Token discipline does not close
  this; "Only select repositories", the customer's ruleset, no Administration, the audit rows and the incident steps
  bound it. To be re-decided before the first external customer (Stage C gate): a separate "setup" App the customer
  can uninstall after merging.

### Amendment (#1326, 2026-12-10): usage-window readings and the account's limit policy

Architect note on #1326; threat model C4 and C9, the rows marked #1326.

Decision 6's concurrency entitlement remains the account's abuse ceiling (#1332 P3). A fourth admission term, the
**account's limit policy** (`accounts.limit_policy`, default Q1+Q2 of #1326), lowers — never raises — the per-runner
cap at claim time from the runner's own **usage-window readings** (`runner_limit_readings`, migration 0066: window,
status, utilization, reset, observed-at; 8-day retention), which are the only subscription telemetry the console holds
(numbers and enums from the CLI's `rate_limit_event`; no credential, header, prompt, output or usage-endpoint read —
decision 7's "the console never sees the credential" extends to its account identity). A stale or absent reading
imposes no cap. The policy never acts on a running job. Readings and policy are the **runner's account owner's**
(ADR 0013's capability table); a project sees of a member's runner only `available | limited (cap 0, until) | paused |
offline`. Member runners (ADR 0013) are governed by their own account's policy wherever they serve. T-5 gains the row
"limit policy: owner write, audited, compare-and-set".

Slice 1 (this amendment's first PR) ships the readings and their storage: the runner reports them on the job
heartbeat (`HeartbeatInput.limits`, runner JWT only; the job's own beat through the socket is refused when it carries
them), the API stores them under the JWT's runner and account with a 5-minute dedupe inside the INSERT, an hourly
sweep keeps 8 days and at most 3000 rows per runner, and revoking a runner deletes its readings. The policy column and
its compare-and-set write exist without a route; the claim term, the held reason and the page follow in slices 2–3.

### Amendment (#1371, 2026-12-25): push tokens for a runner's task job

Design on #1371; threat model C5, the row marked #1371. Token slice 1 ships the console's half, **switched off in
every environment**. The runner's push (below) is connected to a job's launch and asks for a token only when a job
does; no runner starts `task` jobs yet.

- **Who may get a token.** Only an enrolled runner, on its own runner JWT, for a `task` job it holds right now (claimed
  or running, inside its lease), on a runner whose isolation is `user`. The job's console run must be live and not
  stopping, its project must have a connected repository and installation, and the job must hold exactly one open,
  approved item in a workable status (`approved`, `in-progress`, `qa`) on the console tracker. While all work of the
  account is stopped (#1559) nobody gets one: the request's insert and the hand-over both judge it. A job token can never
  reach the route: the runner's job proxy forwards only `events` and `heartbeat`.
- **What the token can do.** It is minted by the environment's App for that installation, narrowed to the one
  repository by id and to exactly `contents: write` (the `job-push` scoped kind; `apps/api/src/jobs/push-token.ts` is
  its only caller). It is never cached and never stored: D1 keeps the request, its outcome and the expiry, not the
  token or a hash of it. Answers carry `Cache-Control: no-store`.
- **Which branch.** The console decides it, not the request (the request body is empty): the gitflow prefix of the
  job's base (`feature` from `dev`, `fix` from `stage`, `hotfix` from `main`), the item number and the job id. It is
  stored once per job (`job_push_branches`, migration 0076) and never changes. It is never a long-lived or default
  branch and never under `chore/product-team-`. A rework job (one carrying a pull request) is refused until the
  console keeps its own record of the pull requests it opened.
- **The expected head (`expectedHead`).** The remote state the push must find: the sha of this job's latest settled
  `pushed` report for its stored branch and repository, else `absent`. It is computed inside the same insert as the
  token row and answered as stored; only the job's own reports count. A push whose report never arrived leaves the
  earlier expectation in place, so the remote's lease refuses the next push rather than overwrite it: a lost report
  costs a retry, never work. The runner's reported sha is a hint; which job a branch belongs to is read from
  `job_push_branches`, and later slices compare the head with GitHub.
- **How many.** One live token per job, and at most `JOB_PUSH_TOKENS_PER_HOUR` requests per job per hour; both are
  judged inside the D1 insert, so concurrent requests cannot pass them together. A token minted while the job ended,
  or while the operator's stop or the account's was set, is revoked and never handed out; its withheld audit row records whether GitHub took
  the revoke. When a live token is refused, the answer names its id only to the runner it was issued to, while that
  runner holds the job, so a hand-over the runner never received can be settled `unknown` and asked for again; the
  hourly count still bounds it. Once `JOB_PUSH_UNKNOWN_TOKENS_MAX` tokens of a job settled `unknown` have not expired,
  the next request is refused until the first of them does.
- **The record.** The runner settles each token once: pushed (with the full commit sha), refused, unused or
  unknown, and whether it revoked the token; a second, different report is refused. `unknown` (migration 0079) is a
  token its runner does not hold, because the answer was lost or the runner restarted: the console treats it as
  possibly used. It names no commit, is never reported as revoked, counts towards the hourly limit and leaves the
  expected head as it was, so the remote's lease judges the next push. A settle is taken until the token's expiry
  plus `JOB_PUSH_SETTLE_GRACE_SECONDS`, from the same runner, even after the job finished, because the token can push
  until it expires. A token handed out, a token withheld after GitHub was asked and a settle each write an audit row
  (ids and enums only); a request refused before GitHub is asked is only logged, with its reason.
- **Switching.** On only when `ALLOW_JOB_PUSH_TOKENS` is exactly `true` in `apps/api/wrangler.jsonc` for that
  environment (never `--var`, a secret or a dashboard edit), and stopped without a deploy by the `job-push-token` row
  of `operator_stops` (runbook: deploy-and-rollback, "Job push tokens").
- **The runner's push (token slice 2).** A job never holds a GitHub token: it asks its runner through the job socket,
  `POST /ops/push`, and names nothing (the op replaces the `vcs-token` op planned in ADR 0006). `JobPusher`
  (`apps/runner/src/jobs/job-pusher.ts`) does the rest, for a `task` job on the `user` backend only:
  1. A process of the job's user writes the checked-out commit as a git bundle to a pipe. The runner opens no path of
     the job's and runs no git in its clone. It caps the bytes, the objects and the time, and checks every object in a
     fresh repository of its own that borrows only the project's mirror.
  2. Only then does it ask the console for a token. It holds the answer to the shared branch rules, to this job's own
     branch name and to the repository its mirror is of, by the name GitHub gives for the token's repository id.
  3. It pushes that one branch under a lease on the expected head, always as a fast-forward: no tag, no delete, no
     rewritten commit. Git runs with config from the runner's code alone, and the token is in its env config, never in
     an argument, a URL or a file. What the remote then shows decides whether the push counts.
  4. It revokes the token and settles it, whatever happened. At the job's end `JobPusher.close()` revokes a token in use
     without waiting for git. A report the console did not take is sent again before the next token and at that end.

  `run-job.ts` gives the job's socket its pusher; every other job, and every other backend, gets 501 from `/ops/push`. Any
  stop of the job (a cancel or a stop of the run or the account, a console out of reach, the time limit, the runner's
  shutdown) closes the pusher at once, before the job's processes are gone, and the job's end closes it in every case.
  A `task` job is refused at launch (`git-too-old`) when the runner's own git lacks the security fixes of July 2025
  (`git/patched-git.ts`), because that git reads the job's commits. The runner removes what a push left behind when it
  starts. The plugin's commands use the push with slice 3.
- **Within these rules, what a runner host can do.** A runner host can obtain push tokens only for the jobs it holds,
  each bounded to one repository, Contents write, its console-decided branch, the job's lease and the hourly count.
  Long-lived branches stay protected by the repository's own rules (R1). Merges are the owner's, through the
  console's gate (#1556).

### Amendment (#1695, 2026-12-29): read tokens for a runner's git

Slice 1 ships the console's half, slice 2 the runner's. **Switched off in every environment.**

- **Why.** A runner connected through the console fetches a private repository with no git access set up by hand.
- **Who may get one.** The runner that holds a job's live lease, on its own runner JWT, for any kind of job, on a runner
  whose isolation is `user`. Other isolations are refused until a test shows that a job there cannot see the token.
- **What it can do.** Read the contents of one repository, named by the id in the project's row (scoped mint kind
  `job-read`: `contents: read`). A project's repository id never changes once set (migration 0018), and an archived
  project gives no token. The request names nothing. The runner checks the answer against its claim.
- **Consent.** Once switched on, a runner can read every repository of the projects in its scope. The scope picker
  (`RunnerScopePicker`: connecting a runner and changing its projects) says so, whatever the switch is: the whole code with
  its history, private repositories included, readable by whoever manages the computer, and kept there after a project is
  taken off the runner or the runner is revoked. The switch is never turned on in an environment whose console does not say it.
- **Limits.** One token per attempt of a job that its runner held (one never reported counts once it expires), one live
  token per job, an hourly cap, and a wait after repeated lost answers, all judged inside the insert. The hand-over judges again the lease, the scope, the
  repository, the installation, the account's stop and the operator's. A token that fails it is revoked, not handed out.
- **The record.** `job_read_tokens` (migration 0084), a table of its own: push tokens hang on a branch. Never the token.
  Outcomes: `fetched`, `failed`, `unused`, `unknown` (lost on the way, possibly used).
- **Switching.** `ALLOW_JOB_READ_TOKENS` and the operator's stop `job-read-token`, both apart from the push's (runbook:
  deploy-and-rollback, "Job read tokens").
- **In the runner.** One token per attempt serves GitHub's word on the repository and the fetch of the mirror, for every
  repository the console names, public ones included. An address in `config.json` keeps the computer's own access. Only a
  backend that declares a job user of its own (`hasOwnJobUser`) asks. The token is in the env of the fetching git alone
  (`tokenFetchEnv`: empty HOME, no helper, no redirect, no maintenance left running), and it is revoked before anything is
  copied for the job, at every stop and at every end.
- **Fallback.** The computer's own access is used only when the console gave no token. After it gave one, a refused fetch,
  another repository id or a rename ends the job.
- **Jobs do not fetch.** The mirror brings every branch before the start, and no listed job command reaches a remote
  (`claude/no-remote-git.spec.ts`). A job never gets a credential.
- **Accepted.** A token whose revoke failed lives until GitHub's expiry, within the hour: read-only, one repository.

## Delivery

Rows are in build order; ids are the ones the child issues of #446 carry; tiers are the architect's
(`reference/schedule-and-models.md`); `security` on every row that touches identity, keys, scope or VCS writes.
Migration numbers are placeholders (see "Data model").

### Stage A — before the team-console tracker cutover

| Id | Issue | Scope | Tier | Depends on |
| --- | ----- | ----- | ---- | ---------- |
| 2-0 | Hardening before any job token exists | typed `JobRole` through `Identity`/`PolicyActor`/matrix with an exhaustive spec; role groups once in `job-roles.ts`; `isTrackerMatrixRoute` trailing slash = Hono strict routing; idempotency keyed per identity; `edit-after-approval` (title/body frozen for jobs once `approved_at IS NOT NULL`; kind/severity/tier/sprint stay editable by editing roles); `@shared/redaction` + 422 `body-secret` on job-written bodies; owner-only `POST …/items/:key/events/scrub` | standard, security | #458 (merged) |
| T-1 | Accounts: data foundation | the accounts migration (`accounts`, `users`, `sessions`, `account_members`, `invites`, `installations`, `user_connections`, `audit_events`, `projects.account_id` + `installation_id` + `repo_id`) with the backfill of the owner's account/user/membership from `owner_connections` + `OWNER_EMAIL`; `@worker/db` repos (append-only `AuditRepo`, tested); `entitlementsOf`; contracts + guards; reserved-slug list | heavy, security | — (parallel to 2-0) |
| T-2 | Account scope on every route | `accountAccess`; `projects/lookup.ts` with scope; the `member` actor; **deny-by-default route inventory spec** over `app.routes`; `/needs-you`, `/overview`, `/github/*`, `/push` restricted to the scope; `audit_events` on existing owner actions; `GET /api/v1/accounts/:id/{members,audit,settings}`; `identity.kind = 'user'` gains `userId` + `memberships` (the Access owner maps to the owner's user row until T-3 — by the explicit link, never by email); **webhook invariant** in `apps/hooks` (`installations.account_id = projects.account_id`, repository by id); `repo_id` backfill; the two-account e2e (first version) | heavy, security | T-1, 2-0 |
| 2-A | Runners, enrolment, runner JWT, jobs and job tokens (account-scoped) | the runners/jobs migration with `runners.account_id/name/hosted/isolation/allowed_projects/version/pinned_version`, `projects.runner_policy`, `accounts.default_runner_policy` (the claim statement honours `pinned`/`any`/`failover`, decision 12), `jobs.account_id/dispatch/bootstrap_*/actions_run_id/reserved_usd/cost_usd`, `job_events`, `team_state`, `role_keys` (empty); `POST /runner/enrol|jobs/claim|:id/heartbeat|:id/events|:id/finish`; runner JWT alone on `/runner/*` (Access optional); `POST /runner/oidc-exchange` (GitHub OIDC → job token, claims verified as decision 7a′); opaque job token accepted only with its runner; job scope = own project; owner `POST …/jobs` (Run now, 409 `job-exists`), job reads, `team/pause|resume`; `POST /api/v1/accounts/:id/runners/enrolment-code`, list, revoke; `GET /api/v1/runner/release`; matrix + inventory rows; sentinel test for tokens/codes in logs | heavy, security | 2-0, T-2 |
| 2-B | Runner for customers (`apps/runner`) | socket key agent/proxy with peer check; `run-once`/`run --loop`; mirror + fresh clone; hook-type config refusal; fresh `HOME`/`TMPDIR`; read-only managed settings, hooks off; redactor; usage budget (concurrency, back-off/pause on rate/usage-limit output — the owner's subscription limits included); `roles.<role>.model`; **four backends** (`container` default, `user` with the L3 layout and its installer steps, `actions-ephemeral`, `none`); credentials as locations, never values (the owner's Claude sign-in stays on his host); refuse any OAuth credential in hosted mode; **installer** (Sigstore + attestations, separate release workflow, `v*` tag ruleset, cosign images, Homebrew tap) with the **trust root pinned in the binary**, no downgrade, pin/opt-out; plant-then-verify test on `user` and `container`; `docs/runbooks/runner.md` per backend; Dockerfile for the image. **Stage A needs PRs 1–3** (proxy, run-once + `user`/`container` backends, installer); **PR 4 — `team-console-runner.yml`** with every control of decision 7(a′) and the OIDC exchange — is not a Stage A prerequisite and may follow as its own issue | heavy, security | 2-A (PR 1–2 on `dev`) |
| 3a | `@worker/vcs` interface + GitHub reads; `pull_requests` sync | interface, `vcs-github` over `GitHubAppAuth`/`GitHubClient` (repository, branches, `files.read`, `pullRequests.get|list|files`, `ci.status`, `webhooks.verify|parse`); writes throw `forbidden`; `pull_requests` table filled from `/hooks/github` and on demand; `GET …/prs` | standard, security | — (parallel) |
| 2-E | Settings › Runners, Run now, job log tile | enrolment code + `enrol` command, runner list (name, backend, version — behind the minimum flagged — `last_seen_at`, host, paused/usage-limit state, revoke), `allowed_projects`, **runner policy per project and account default** (`pinned` \| `any` \| `failover`, decision 12) switchable without re-enrolment, Run now kind picker, current/queued job + events with the runner that holds it, board Run-log tile from `jobs`/`job_events` for console-tracker projects | standard, security | 2-A |
| #437 | Import + cutover screen (open, re-scoped) | depends on 3a reads, not 3b; the switch refuses while a runner of the account has backend `none`; audit rows for switch and rollback | heavy, security | 1a′, 3a, T-2, #409 |
| #436 | Plugin 0.12 pre.N (`geeera/product-team-plugin`) | `runlog` → `POST …/jobs/:id/events` and `team/pause|resume`; the socket transport verified against 2-B | heavy | 2-A, 2-B |

### Stage C — after the cutover, before the first customer (ends with the first-customer security gate)

| Id | Issue | Scope | Tier | Depends on |
| --- | ----- | ----- | ---- | ---------- |
| T-3 | Sign in with GitHub, sessions, invites, roles | OAuth with `__Host-tc_preauth` state + PKCE + single use (`auth_states`); `__Host-tc_session`; self-service accounts (rate-limited); invites (owner invites bound to a login; open invites member-only, ≤ 72 h, revocable; fragment token, GET screen → POST accept, rate-limited, never logged); member list and roles (last owner protected); the explicit Access↔GitHub link; `/admin/*` verifies the Access JWT + operator allowlist in the Worker; `OWNER_EMAIL`/Access retired from `/api/*`; screens | heavy, security, needs-design | T-2 |
| T-4 | Per-account installations and project creation | setup-URL `state` signed + session-bound + single-use; `GET /user/installations` check with the user's token; link/unlink with audit; project creation only from a linked installation, `repo_id` recorded; `user_connections` for owner-grade writes (#386 re-based); `project_installation` columns retired | heavy, security | T-3 |
| T-5 | Billing seam and operator admin | enforcement of every entitlement at its limit; `/api/v1/admin/*` (account list, plan, entitlements, suspend) behind Access + allowlist; audit rows; no payments | standard, security | T-2 |
| T-6 | Account deletion and data export | owner-of-account export (JSON per table, plain text); deletion with a 14-day grace; installation unlink, runner revoke, keys destroyed; audit | standard, security | T-3 |
| H-1 | BYOK inference keys | `inference_keys` + `account_spend` migration; the "Sealing" envelope on a separate Worker secret; set/rotate/revoke in Settings; API-key shape validated (no OAuth tokens); `last4` only; `key_enc` through one dispatcher-only repo method (import-graph test); redactor `sk-ant-`; sentinel test; audit | heavy, security | T-3 |
| H-2 | Hosted dispatch | `HostedBackend` (`start`/`destroy`/`status`); Fly first (one app per account, isolated network, no inbound, egress allowlist, app-scoped token), Cloudflare Containers second; bootstrap-token claim with the key released once in the response; sidecar evaluated; `--max-budget-usd`; spend reservation and reconciliation; 80 % alert; delete at finish + sweep; two-account plant-then-verify; hosted enabled per account only after the workspace-limit confirmation; `needs:owner` (spend approval) | heavy, security | H-1, 2-A, 2-B |
| gate | First-customer security gate | the checklist of decision 11 run and recorded on the issue before the manifest flips public | — | T-3 … T-6, H-1 (H-2 if hosted is offered) |

### Stage B — gate cutover (independent of the tracker)

| Id | Issue | Scope | Tier | Depends on |
| --- | ----- | ----- | ---- | ---------- |
| 2-C | Role keys, review jobs, verdicts, gate read | `POST /runner/keys`; `review` job kind; `POST …/prs/:number/reviews` (console-derived roles and head); `/jobs/:id/children` (non-verdict roles); `POST verdicts` with the full check order; lineage = child-token parentage; `GET gate` = `@worker/gate` port of `review.py`, golden-tested | heavy, security | 2-A, 2-B, 3a |
| 3b | VCS writes: per-job tokens, gate status, console merge, ruleset | least-privilege `credentials.gitToken`; `team-console/gate/<base>`; `POST merge` with the gate re-run; base-change failure; environment-scoped deploy secrets; ADR 0003 decision 8 row; owner `access` question (app permissions incl. `actions: write` for 7a′ dispatch, and the ruleset) | heavy, security | 3a, 2-C |

## Owner decisions (2026-11-09, owner, team chat — recorded on #446)

Items 1–8 were recommended by the architect and **accepted by the owner on 2026-11-09 in the team chat**; they are
owner decisions, not open questions. Item 9 is still open.

1. **Your team's inference credential** (decision 10) — **decided (revised the same day)**: for now the team runs
   on a **self-hosted runner with the owner's personal Claude subscription**, signed in through Anthropic's flow on
   the runner host; the credential never leaves that host; the grey zone of unattended subscription use is the
   owner's accepted risk for his own team. The earlier choice (his own API key under a $50/month cap) is withdrawn
   for now and remains available as a switch to mode (a′) or (b) later.
2. **First execution mode for team-console** — **decided (revised the same day)**: a **self-hosted runner**,
   backend `user` on the owner's Mac or `container` on a machine he owns, installed and enrolled with the customer
   installer. The GitHub Actions packaging stays a customer option with all of decision 7(a′)'s controls and is not
   a Stage A prerequisite.
3. **Hosted provider and spend** (decision 9) — **decided**: Fly Machines first (≈ $0.03 per 90-minute job, nothing
   idle); Cloudflare Containers second (Workers Paid $5/month, about four jobs included, then ≈ $0.05–0.08 each).
   Hosted mode is **enabled only with a separate spend `/approve`** when H-2 is planned; nothing is deployed before
   it.
4. **Sign in with GitHub as the only customer door**, Cloudflare Access retired from `/api/*` at the first customer
   (decision 3) — **decided: yes.**
5. **Project slugs stay globally unique** (decision 1), a taken slug visible as taken — **decided: yes**;
   per-account URLs are the fallback if customers object.
6. **Team environment** — **decided: production** (first `v*` release, production GitHub App, production Access for
   the operator routes).
7. **Platform-trust statement in the customer terms** (RR14) before the first customer — **decided: yes.**
8. **Roles** `owner`/`member` only for now — **decided: yes**; `admin` later.
9. **`actions: write` on the GitHub App** (decision 7a′ dispatch; an R1-class permission change, minted only as a
   token downscoped to one repository) — **open**; the PM asks it (`access`) together with 3b's permission question,
   before any customer uses the Actions packaging.
   **Extended by #759 (owner decisions on #759):** one App per environment with a kill switch on the
   write path; Environments: Read-only, Contents, Workflows and Pull requests: Read and write on the dev App now, and
   on stage and production only Environments: Read-only until each App's kill switch is turned on; **no
   Administration**; required reviewers or a wait timer on the Environment warn and do not block. See "Amendment
   (#759)" under "Runner, installer and hosted dispatch".
10. **A VPS for a `container` runner of your own** (decision 12) — **open, `money`**: the owner's own spend (a small
    instance is a few euros a month); the team configures nothing until he says so. The Mac alone is enough for
    Stage A.

## Consequences

- Phase 2 grows by the account boundary (T-1, T-2) before 2-A, and the runner (2-B) is built for customers from the
  first commit: installer with a pinned trust root, four backends, the Actions packaging with its controls, no
  Mac-only code.
- `OWNER_EMAIL`, `owner_connections`, `project_installation` and the Access-only door retire at the first customer
  (decision 3); the team's dev/stage keep Access as a perimeter in front of sign-in; the GitHub App manifest stays
  `public: false` until the first-customer gate passes.
- The plugin (0.12) is untouched by multi-tenancy: a job token names one project; `TC_PROJECT` stays a slug.
- The owner's team runs on his subscription through the customer installer's `user` or `container` backend
  (decision 10): his host, his sign-in, his accepted grey zone; switching to an API key (a′ or b) later changes a
  runner config, not the product.
- `CLAUDE.md`'s rules gain: "every account-level table carries `account_id`; every registered route declares a
  scope rule and the inventory spec fails on one that does not; every project is reached through
  `projects/lookup.ts` with the request's scope; webhooks match repositories by id".
- Pricing, invoices, customer support and a status page are **not** designed here; account deletion and export
  (T-6) are part of the first-customer gate.

## Not yet

- Per-tenant D1 or Durable Objects (if the row-level chokepoint ever leaks, the fix is decision 1's rejected
  denormalisation first).
- Email (invites are links; notifications are web push).
- An `admin` role between owner and member; SSO/SAML; audit export.
- Hosted mode on a customer's third-party inference provider (Bedrock, Vertex, Foundry) — the terms allow it; the
  dispatcher's environment is where it would plug in.
- Marketplace listing of the GitHub App; GitLab hosted sign-in (Phase 5).
- Per-account URLs (decision 1's fallback).
