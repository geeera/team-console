# 0015 — Outbound network limits for jobs (an allow-list of hosts per project)

Status: proposed (owner request in the hub chat beside #1554, 2026-12-23; a team decision under
`reference/decision-policy.md`. Design only, reviewed by SECURITY with the threat model update that follows).
Date: 2026-12-23. Amends [ADR 0008](0008-multi-tenant-console.md) row 2-B (the `container` backend's "egress
allow-listing is H-2's", **Verified** `apps/runner/src/config/config.ts:110-112`) and the runner section of
`docs/security/309-threat-model.md` (RR6, C3). Companion: [ADR 0014](0014-parallel-jobs-on-one-runner.md); the
root-level step here joins its one admin step.

Marks as in ADR 0014: **Verified** (code on `dev` `2120fd31`, or a command on the owner's Mac on 2026-12-23),
**Documented (source)**, **Assumed** (how, which slice).

## Context

A job runs the repository's own code and a Claude Code session as a dedicated user with the network open. The job
needs no route to the console: it reaches it over a Unix socket (`TC_API_URL=http://tc/api/v1` with
`TC_RUNNER_SOCKET`, **Verified** `apps/runner/src/env/env-builder.ts:88-91`); the plugin reads `TC_CONSOLE_URL` only
to build links (**Verified** `.claude/product-team/scripts/ptlib/console.py`). It pushes to the repository host
with the team App's token (**Verified** `.claude/product-team/scripts/pr`), talks to Anthropic and to the npm
registry. Everything else is a surprise, and a surprise is where a dependency's beacon, an injected session's
exfiltration or the agent's web browsing goes. The owner asked for "only the hosts a job needs plus what I confirm
per project", with an honest account of what that is worth.

## Decisions

### 1. What the allow-list is and what it is not worth

An allow-list of **host names** per project: a job may open outbound connections only to a listed host; every other
attempt fails at once (`enforce`) or is recorded (`report`). Loopback and the job's Unix socket are never limited.

It stops the cheap channels: a dependency or injected session contacting a host of its own, a miner's pool, a
postinstall beacon, an MCP server named by a repository's `.mcp.json`, the agent browsing on the way to a task, a
typosquatted registry. It does **not** stop exfiltration through an allowed host, and several allowed hosts accept
uploads: `github.com`/`api.github.com` (a pushed branch, a gist, an issue comment, a release asset — the shared push
credential is ADR 0010's Stage A residual), `registry.npmjs.org` (`npm publish`, if a job ever held a publish token),
`api.anthropic.com` (a request with the attacker's own key; the Files API). Only per-job scoped tokens (3b) and the
review gate bound those. The list is worth having for what it stops and for the **report**, which turns an invisible
beacon into a Needs-you line; the threat model must not call it a data-loss control.

### 2. Enforcement: a runner-owned CONNECT proxy carries the policy, the firewall closes the bypass

| Option | Real or advisory | Per slot | Root | Evidence |
| ------ | ---------------- | -------- | ---- | -------- |
| `HTTPS_PROXY`/`HTTP_PROXY` alone | **advisory**: a client may ignore or unset it (`curl --noproxy`, `trust_env=False`, raw sockets) | yes | no | Claude Code honours them, no SOCKS (**Documented** code.claude.com/docs/en/network-config); npm/git/pip/curl (**Assumed** standard, N1 confirms) |
| pf per uid on macOS | **real** for every TCP/UDP socket of that uid; see section 3 for what it misses | yes | yes, at install | `user` is a pf qualifier (**Documented** `man pf.conf`); per-uid matching on macOS 26 for TCP, UDP and IPv6 **Assumed** (N2 proves it, below) |
| Seatbelt network rules | address and port only, never a name; deprecated; nested `sandbox-exec` fails (**Verified** exit 71) | per process | no | rejected as primary |
| `container`: per-job internal network, the proxy the only route | **real**, loopback between jobs closed too, its own resolver | yes | no | `--network` is a config value (**Verified** `config.ts:110-112`); `--internal` networks **Assumed** standard (N4) |
| rootless podman (Linux) | internal network real | yes | no | **Assumed** pasta supports it (N4) |
| nftables `meta skuid` (Linux) | real | yes | at install | **Assumed** standard (N4) |
| GitHub Actions ephemeral | advisory only; GitHub's egress is open | — | — | required hosts **Documented** docs.github.com: `github.com`, `api.github.com`, `*.actions.githubusercontent.com`, `codeload.github.com`, `results-receiver.actions.githubusercontent.com`, `*.blob.core.windows.net`, `ghcr.io`, `*.pkg.github.com`, `pkg-containers.githubusercontent.com`; the `actions` dispatch is **report-only forever** and the toggle says so |

**Decision.** The policy lives in one place on every backend: an **allow-listing HTTP CONNECT and forward proxy per
job** in the runner process (`proxy/egress-proxy.ts`). It judges the CONNECT host (or a forwarded request's `Host`),
refuses with 403 and records the host, otherwise splices bytes without terminating TLS (no certificate is installed,
nothing is read). The isolation option's **firewall** then has one task: refuse every outbound connection of the
slot that is not to loopback or the Unix socket, so the proxy is the only way out.

**The proxy is itself a new door; it is built as one.**

- *Per-job secret.* The proxy listens on `127.0.0.1:<port>` in the runner process — loopback, which ADR 0014 says
  is shared between slots, so slot 2 could use slot 3's proxy with another project's list and pollute its report.
  The job's proxy URL therefore carries a per-job secret, `HTTPS_PROXY=http://job:<32 random bytes base64url>@127.0.0.1:<port>`
  (`HTTP_PROXY` the same, `NO_PROXY=127.0.0.1,localhost,::1`), and the proxy answers 407 to any request whose
  `Proxy-Authorization` is not that job's. The secret is visible to that job's own uid only (its environment), is
  worthless off this host and dies with the job. The job's Unix socket in `sock/` is offered as a second listener for
  clients that can use one.
- *Resolve, check, connect to what was checked.* The proxy runs as `_tcrunner`, outside pf, so it is the place a job
  would aim a request at loopback, link-local or a LAN host. In **both modes** it resolves the host itself, refuses
  any answer in a non-public range (`127/8`, `::1`, `169.254/16`, `fe80::/10`, `10/8`, `172.16/12`, `192.168/16`,
  `100.64/10`, multicast, `fc00::/7`, `::ffff:` mapped forms, `0.0.0.0`) and connects to the exact address it
  checked, never re-resolving (DNS rebinding). An IP literal as the CONNECT host is refused.
- *Ports.* 443 only. Port 80 only for a host the owner marks `insecure: true` in the list (expected: none).
- *Resource limits.* It lives in the process every job shares: at most 64 open tunnels and 16 pending CONNECTs per
  job (503 beyond), a 30 s connect timeout, a 10 min idle timeout per tunnel, no buffering beyond the socket's own;
  a per-job counter of refused hosts capped at `NETWORK_REFUSED_HOSTS_MAX` (section 6). A job that floods it hurts
  only its own quota.

**macOS `user` backend: the pf shape.** `/etc/pf.conf` on this Mac evaluates `anchor "com.apple/*"` and nothing
else, and loads only `/etc/pf.anchors/com.apple` (**Verified** `cat /etc/pf.conf`). A top-level anchor of our own
would load and never be evaluated. Two working shapes:

| Shape | How | Trade-off |
| ----- | --- | --------- |
| **Sub-anchor under Apple's wildcard** (chosen) | `pfctl -a com.apple/com.team-console.jobs -f <prefix>/pf/jobs.conf` from a LaunchDaemon `com.team-console.pf` at boot (`RunAtLoad`), plus `pfctl -E` (reference-counted enabling, **Verified** the comment in `/etc/pf.conf`) | lives in Apple's namespace; a macOS update that replaces `/etc/pf.conf` leaves the wildcard line in place (it is Apple's own); Apple services add and remove their own sub-anchors there without flushing ours (**Verified** the same file's comment); risk: Apple renames the wildcard — the proof step below catches it |
| A line in `/etc/pf.conf` | `anchor "com.team-console"` appended | updates have replaced that file (via search); requires editing a system file at install; rejected |

The rules, rendered per installed slot uid by `install` from a template like the sudoers rule (`templates.ts`),
root-owned under the root-owned prefix and listed in `assertAllowedPaths` (**Verified** `install.ts:513`):
`block return out quick proto {tcp udp} from any to !127.0.0.0/8 user _tcjobN` and the IPv6 twin (`to !::1`), for
each of the five users. `block return` so a refused client fails at once instead of hanging.

**How install proves the rule is evaluated**, not only loaded: after loading, `install` (as root) reads
`pfctl -a com.apple/com.team-console.jobs -s rules` and then runs `job-exec` as `_tcjob2` with
`nc -z -w 3 1.1.1.1 443` (a fixed public address, no DNS) expecting an immediate refusal, and `nc -z 127.0.0.1
<a port the installer listens on>` expecting success. The runner's `self-check` repeats the probe pair through the
first installed slot. `preflight` at start reads the daemon's status file (`<prefix>/pf/status`, written by the
daemon's script with the `pfctl` exit code and time, root-owned, world-readable) — **Assumed** this is enough, since
`pfctl -s` needs root (**Verified** `pfctl -s info` → Permission denied); N2 settles it.

### 3. DNS, IPv6, UDP and QUIC, SNI, loopback — what the firewall misses

- **DNS is not closed on macOS by a per-uid rule.** `getaddrinfo` does not send UDP from the job: it asks
  `mDNSResponder` over `/var/run/mDNSResponder`, a world-writable socket (**Verified** `srw-rw-rw- root daemon`),
  and the daemon sends the query under its own uid, outside the slot's pf rules. A job can therefore leak data in
  query labels (`<base32 chunk>.attacker.example`) even under `enforce`, with the resolver's cache and the answer
  as a slow return channel. Nothing reasonable closes it on the `user` backend: a pf block on the daemon's uid
  breaks the Mac's DNS; a Seatbelt deny of that socket is deprecated and collides with Claude Code's sandbox;
  there is no per-uid resolver policy in macOS. **Residual, named**: low bandwidth, visible only to the ISP's
  resolver, not to us. It is closed on `container`/L4 (the job's resolver is the proxy's network, with no route)
  and is one more reason L4 stays on the list. The proxy resolving names on the job's behalf removes the *need* for
  a job to resolve, not the ability.
- **IPv6.** Rules in both families; `NO_PROXY` names `::1`.
- **UDP and QUIC.** A CONNECT proxy is TCP; pf blocks the slot's UDP. HTTP/3 falls back to TCP in curl, Node and
  browsers; WebRTC, mDNS from a job, NTP: gone, acceptable.
- **SNI vs CONNECT host.** The proxy judges the CONNECT host; a client may send a ClientHello with another SNI to a
  front serving both (domain fronting through an allowed CDN). N1 splices only; N3 peeks the ClientHello's SNI
  (no decryption) and requires it to equal the CONNECT host or be absent. Residual until N3.
- **Loopback.** Always allowed: a job's dev server, Miniflare, Playwright's browsers, the e2e stack's fakes
  (**Verified** `apps/console-e2e/src/stack/stack-ports.ts`). Between slots it stays open (ADR 0014 §1).

### 4. Where the list lives, who may change it, validation

- **Never from the repository.** A `project.yml` or `.mcp.json` key would let the pull request under review grant
  itself a host. The list is the owner's, in the console, like the gates (ADR 0009: `project.yml` is import-only).
- **In team config.** `team-config/v1` gains an optional member `network`: `{ "egress": "report" | "enforce",
  "hosts": [{ "host": "<name>", "insecure"?: true }] }`, `TEAM_CONFIG_BOUNDS.networkHosts.max = 50`. A contract with
  fixtures: new `apps/api/fixtures/team-config/*.json` cases and a plugin lock bump (**Verified** CLAUDE.md "Team
  configuration"). Edited on Settings › Team through the same `PUT` with `If-Match` (422 `team-config-invalid`,
  `field: network.hosts[3].host`); every change is a revision with its diff words; a member sees text.
- **Validation** (`checkNetworkHosts` in `@shared/contracts`): after `withoutInvisibles`, lowercase ASCII LDH labels,
  1–253 bytes, no scheme, path, port, userinfo or trailing dot, no IP literal; at most one leading `*.` and only
  when hand-typed in Settings (never from a proposal, section 6), matching one or more labels under the domain and
  never the apex; a wildcard whose remainder has fewer than two labels is refused (no Public Suffix List is
  shipped); `localhost`, `*.local`, `*.arpa`, `*.internal`, `*.onion` refused. Non-ASCII input is converted to its
  `xn--` form and stored so; the form shows both the stored `xn--` name and its Unicode rendering and refuses a
  label mixing scripts (**Assumed** a small confusables check suffices; N1 names the rule). Duplicates are one.
- **The base list** — what a job needs, nothing a job merely might like; report-only confirms each before `enforce`
  is offered:

  | Host | Why | Mark |
  | ---- | --- | ---- |
  | `api.anthropic.com` | the Claude Code session itself | **Documented** (code.claude.com network-config) |
  | the project's git host: for GitHub `github.com`, `api.github.com` | clone, push, `gh` | **Verified** in the plugin's `pr` and `backlog` scripts; both also **Documented** on the same page |
  | `codeload.github.com`, `objects.githubusercontent.com` | tarballs and release assets some installs fetch | **Assumed**; N1's report decides whether they stay in the base |
  | `registry.npmjs.org` | `npm ci` | **Verified** `npm config get registry` |

  Deliberately **not** in the base: `storage.googleapis.com` (serves any bucket: an exfiltration target; Claude
  Code lists it for its native installer, which a job never runs), `claude.ai`, `platform.claude.com`,
  `sso.claude.com` (sign-in), `downloads.claude.ai` (installer), `statsig.anthropic.com`, the Datadog intake
  hosts (telemetry; the job env sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, which the page says turns
  non-essential traffic off — **Assumed** that covers Statsig; N1's report shows it), `hcaptcha.com`,
  `challenges.cloudflare.com` (browser sign-in). Each is **Documented** (same page) as a Claude Code host and
  excluded on purpose; if N1 shows a session failing without one, it is added with the reason recorded here.
- **A job may only propose.** No route lets a job write `network.hosts`; a refused host reaches the owner as data
  (section 6).

### 5. What breaks, and which hosts

- `npm ci` here: the registry, plus binary downloads — Playwright browsers from `cdn.playwright.dev` /
  `playwright.download.prss.microsoft.com` (**Documented** via a Claude Code sandbox issue; `PLAYWRIGHT_DOWNLOAD_HOST`
  overrides), esbuild/sharp/workerd as optional npm dependencies (fine). pip: `pypi.org`, `files.pythonhosted.org`
  (**Assumed**). Homebrew (`formulae.brew.sh`, `ghcr.io`): a job should not install software; proposable.
- Wrangler and Miniflare: workerd from npm; `wrangler deploy --dry-run` is **Assumed** offline (N1 sees it).
- Browser tests: loopback keeps working; the e2e suite fails on any request off the app origin anyway (**Verified**
  CLAUDE.md "E2e").
- The agent's research: **WebSearch** runs server-side on the API (**Documented** Anthropic docs, `web_search`) and
  keeps working through `api.anthropic.com`; Claude Code's **WebFetch** fetches from the client after a safety check
  (**Assumed**, from the docs' wording and third-party analyses; N1's report shows it). Under `enforce` a fetch to an
  unlisted host fails and the tool error says so; the owner adds the host or runs the item under `report`.

### 6. How a refused host reaches the owner, and how the owner approves

- **Record.** A job `notice` event `{ network: { mode, refused: [{ host, count }] } }`: the host as checked text,
  the count, never the URL path, query, port or body; at most `NETWORK_REFUSED_HOSTS_MAX` (20) distinct hosts per
  job, the rest counted as `other`; flushed with the job's event batch (**Verified** `apps/runner/src/jobs/event-queue.ts`)
  at most once a minute and at finish. The host string is **attacker-controlled text**: rendered by interpolation
  with `dir="auto"`, never a link, never in a push title.
- **Where.** The job card's event tail, and one Needs-you row per project «Задания просили доступ к N адресам»
  (inbox kind `network-refused`, from the last 7 days' notices, `canManage` only) opening a sheet with hosts,
  counts and the jobs' kinds — never prompt or output. Under `report` the row says «пока только наблюдение».
- **Approval is a confirm, not a tap.** Choosing a host from the sheet opens `Sheet.confirm` that shows the exact
  stored host in a code block, its Unicode rendering when it is `xn--` (with the warning «имя содержит
  не-латинские символы»), the registrable part in bold (the last two labels; **Assumed** good enough without a
  PSL), the count and job kinds, and a checkbox «Я проверил(а), что этот адрес нужен проекту». Only the **exact
  host** can be approved from a proposal — never a wildcard, never a parent domain; a wildcard is typed by hand in
  Settings › Team. Confirming `PUT`s the team config with the host appended (ordinary revision, audit, `If-Match`; a
  412 shows the conflict banner). There is no approvals table: the revision is the record. «Скрыть» hides the host
  from the row for 7 days on the device only (`localStorage`, like `AnsweredItems`).
- A job never learns the outcome; the next job reads the new config through its claim's `teamConfig`.

### 7. Fail closed: an `enforce` project is claimed only by a runner whose filter is proven

Falling back to report-only when a project says `enforce` and the filter is missing would be fail-open. **Decision:**
the runner declares on every claim body `egress: 'enforced' | 'report'` — `enforced` only when start-up `preflight`
found the pf daemon's status fresh and its own probe pair passed (section 2), or on `container` with the internal
network up. The claim admits a job of a project whose current config says `enforce` only to a runner that declared
`enforced`: one term in the family of `accessSources`, `(json_extract(tc.config, '$.network.egress') IS NOT 'enforce'
OR json_extract(me.capabilities, '$.egress') = 'enforced')`, over the `team_configs tc` the claim already joins
(**Verified** `jobs.repo.ts:839`), the declaration stored before the claim reads it (**Verified** the pattern
`runner-jobs.ts:239-256`). The job then waits visibly: `JOB_HELD_REASONS` gains `egress-filter`, the job card says
«ждёт раннер с сетевым фильтром», and the runner card says «сетевой фильтр не активен» with the fix line
(`install --yes`). Nothing silently runs open. Under `report` the term admits every runner.

### 8. Rollout

1. `network.egress` defaults to `report` for every project: the proxy and env are set, the firewall step may or may
   not be installed, every connection the proxy would refuse is recorded. Clients that ignore the proxy are not seen
   in this phase — the known blind spot of report-only, stated on the Team page.
2. After a sprint of reports the owner switches a project to `enforce`; section 7 holds it to proven runners.
3. The `actions` dispatch stays `report`.

### 9. What this must not block

#1559 and #1560 are untouched: the proxy is per job and dies with its registry entry; an all-slots kill closes every
proxy. ADR 0014's slices do not depend on this ADR; N2's root step is added to the same `install --yes` as 0014 S1b
when they land together.

## Slices

| # | Slice | Size | SECURITY | Acceptance |
| - | ----- | ---- | -------- | ---------- |
| N1 | **Contract and report-only proxy.** `network` member, `checkNetworkHosts` (punycode, no wildcard from input paths other than Settings), fixtures and lock bump; the base list; the per-job proxy with its secret, non-public-address refusal, port rule and resource limits; env vars + `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`; the `notice` payload; the Team page shows the list, mode fixed at `report`. | M | yes | specs drive `curl`, Node `fetch`, `git ls-remote` through the proxy on `none`: allowed hosts pass; a refused host → 403 and one notice line with the host only; a wrong or missing `Proxy-Authorization` → 407; a host resolving to `127.0.0.1`, `10.0.0.5` or `169.254.169.254` is refused in report mode too; a CONNECT to port 25 refused; a URL path never appears in an event or log; a host with path, port, IP, trailing dot or mixed scripts is 422 with `field`; a job cannot `PUT` team config. |
| N2 | **The firewall on macOS `user`.** Sub-anchor file and `com.team-console.pf` daemon templates per slot uid, install steps, the install-time probe pair, `self-check`, the status file and `preflight`'s `egress` declaration. | M | yes | `install --dry-run` lists the two files, the daemon and the probe; on a Mac with the step run, `nc` as `_tcjob2` to `1.1.1.1:443` fails at once, to `127.0.0.1` succeeds, UDP from the slot is refused, the IPv6 twin holds; with the daemon unloaded the runner declares `report`. The **Assumed** per-uid matching on macOS 26 is settled here. |
| N3 | **Enforce.** `egress: enforce` in the proxy; the claim body's `egress` declaration accepted and stored (`checkClaimRunnerInput`), the claim term and the `egress-filter` hold; the Needs-you row and the approval confirm; the SNI check. | M | yes | e2e: a seeded notice shows the row to the owner and not a member; the confirm shows the exact host and refuses a wildcard; the approval writes a revision; an `enforce` project's job is not claimed by a `report` runner and shows `egress-filter`; a ClientHello naming another host is refused and recorded under the SNI host. |
| N4 | **`container` and Linux.** Per-job internal network with the proxy as the only route; nftables/pasta notes; runbook. | M | yes | the job's container has no default route and reaches the proxy; DNS from the container goes nowhere but the proxy's network. |

Order with ADR 0014: **S1a → S1b → S2 → S1c → S3 → N1 → N2 → S4 → N3 → S5 → S6 → N4.** N1 does not need slots;
N2 needs the slot uids final (S1b).

## Rejected alternatives

| Alternative | Why not |
| ----------- | ------- |
| Proxy env variables alone | advisory; kept as the mechanism, not the control |
| The allow-list in pf by IP | names move between IPs and CDNs; pf has no names |
| A top-level pf anchor of our own | never evaluated: `/etc/pf.conf` evaluates `com.apple/*` only (**Verified**) |
| Editing `/etc/pf.conf` | replaced by macOS updates; a system file at install |
| Seatbelt network rules | address/port only; deprecated; nesting breaks Claude Code's sandbox |
| A TLS-intercepting proxy with a CA | sees every byte of every job, the subscription token included |
| The list in `project.yml` / `.mcp.json` | the PR under review grants itself hosts |
| A separate approvals table | the revision already is the record |
| Fallback to report-only when the filter is missing | fail-open; the claim term holds the job visibly instead |
| One-tap approval | a host chosen by untrusted code is a phishing path; a confirm with the exact host |
| Blocking slot-to-slot loopback or DNS with pf | pf `user` is the sender's uid; DNS goes through `mDNSResponder`'s uid; both need L4 |
| Enforce from day one | report-only shows what breaks first |

## Questions for the owner

1. **Default mode for new projects after the trial sprint.** Recommendation: `enforce` for console-tracker projects,
   `report` for GitHub-Issues projects, per project in Settings › Team.
2. **Research tasks under `enforce`.** WebFetch to an unlisted host fails; recommendation: accept, add hosts from
   the Needs-you row; WebSearch keeps working.
3. **The SNI check (N3)**: recommendation yes, else an allowed CDN is an open front.
4. **The DNS residual on the Mac.** Nothing reasonable closes it without containers. Recommendation: accept it,
   named in the threat model, and revisit with L4.
5. **GitHub Actions dispatch stays report-only.** Recommendation: say so on the toggle.

## Consequences

- Every job gets a proxy URL with a per-job secret and two env variables; tools that ignore proxies fail under
  `enforce` and show by name in the report.
- `team-config/v1` grows one optional member; the plugin's lock bumps once; `JOB_HELD_REASONS` gains `egress-filter`;
  the claim gains one capability term.
- The install gains one root-owned anchor file, one status file and one LaunchDaemon; `assertAllowedPaths` grows.
- The threat model gains rows for: DNS through `mDNSResponder` (residual on `user`), domain fronting until N3,
  slot-to-slot loopback, exfiltration through allowed upload-accepting hosts, clients that ignore the proxy under
  `report`, the proxy as a door (secret, address check, limits), the `actions` dispatch's open egress.
