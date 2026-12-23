# 0015 — Outbound network limits for jobs (an allow-list of hosts per project)

Status: proposed (owner request in the hub chat beside #1554, 2026-12-23; a team decision under
`reference/decision-policy.md`. Design only; reviewed by SECURITY as part of component **C14** of
`docs/security/309-threat-model.md`, residuals RR25, RR26, RR28, RR29, worked in below). Date: 2026-12-23. Amends
[ADR 0008](0008-multi-tenant-console.md) row 2-B (the `container` backend's "egress allow-listing is H-2's",
**Verified** `apps/runner/src/config/config.ts:133-134`). Companion: [ADR 0014](0014-parallel-jobs-on-one-runner.md);
the root-level step here joins its one admin step.

Marks as in ADR 0014: **Verified** (code on `dev` `2120fd31`, or a command on the owner's Mac on 2026-12-23; "C14"
names a check the security review made), **Documented (source)**, **Assumed** (how, which slice).

## Context

A job runs the repository's own code and a Claude Code session as a dedicated user with the network open. It needs
no route to the console: it reaches it over a Unix socket (`TC_API_URL=http://tc/api/v1` with `TC_RUNNER_SOCKET`,
**Verified** `apps/runner/src/env/env-builder.ts:88-91`); the plugin reads `TC_CONSOLE_URL` only to build links
(**Verified** `.claude/product-team/scripts/ptlib/console.py`). It pushes to the repository host with the team App's
token (**Verified** `.claude/product-team/scripts/pr`), talks to Anthropic and to the npm registry. Everything else is
a surprise, and a surprise is where a dependency's beacon, an injected session's exfiltration or the agent's web
browsing goes. The owner asked for "only the hosts a job needs plus what I confirm per project", with an honest
account of what that is worth.

## Decisions

### 1. What the allow-list is and what it is not worth

An allow-list of **host names** per project: a job may open outbound connections only to a listed host; every other
attempt fails at once (`enforce`) or passes and is recorded (`report`). Loopback and the job's Unix socket are never
limited.

It stops the cheap channels: a dependency or injected session contacting a host of its own, a miner's pool, a
postinstall beacon, an MCP server named by a repository's `.mcp.json`, the agent browsing on the way to a task, a
typosquatted registry. It does **not** stop exfiltration through an allowed host (RR26, Medium, accepted), and the
hosts a job needs accept uploads: `github.com`/`api.github.com` (a pushed branch, a gist, an issue comment, a release
asset — the shared push credential is ADR 0010's Stage A residual), `registry.npmjs.org` (`npm publish`, if a job ever
held a publish token), `api.anthropic.com` (a request with the attacker's own key; the Files API). Only per-job scoped
tokens (3b) and the review gate bound those. On the `user` backend it is **hygiene and detection, not a data-loss
control and not a boundary between slots** (C14's verdict); the console's text never says otherwise.

### 2. Enforcement: a runner-owned CONNECT proxy carries the policy, the firewall closes the TCP/UDP bypass

| Option | What it is | Per slot | Root | Evidence |
| ------ | ---------- | -------- | ---- | -------- |
| `HTTPS_PROXY`/`HTTP_PROXY` alone | **advisory**: a client may ignore or unset it | yes | no | Claude Code honours them, no SOCKS (**Documented** code.claude.com/docs/en/network-config); npm/git/pip/curl **Assumed** standard, N1 confirms |
| pf per uid on macOS | **real for TCP and UDP sockets the slot owns**, nothing else (section 3) | yes | at install | `user` is a pf qualifier (**Documented** `man pf.conf`); per-uid matching on macOS 26 **Assumed**, proven by N2's probes |
| Seatbelt network rules | address and port only; deprecated; nested `sandbox-exec` fails (**Verified** exit 71) | per process | no | rejected as primary |
| `container`: per-job internal network, the proxy the only route | **real**, loopback, DNS and ICMP closed too | yes | no | `--network` is a config value (**Verified** `config.ts:133-134`); `--internal` networks **Assumed** (N4) |
| rootless podman / nftables `meta skuid` (Linux) | internal network real / real | yes | no / at install | **Assumed** (N4) |
| GitHub Actions ephemeral | advisory only; GitHub's egress is open (RR29) | — | — | required hosts **Documented** docs.github.com (`github.com`, `api.github.com`, `*.actions.githubusercontent.com`, `codeload.github.com`, `results-receiver.actions.githubusercontent.com`, `*.blob.core.windows.net`, `ghcr.io`, `*.pkg.github.com`, `pkg-containers.githubusercontent.com`); `enforce` and the `actions` dispatch exclude each other (section 7) |

**Decision.** The policy lives in one place on every backend: an **allow-listing HTTP CONNECT and forward proxy per
job** in the runner process (`proxy/egress-proxy.ts`). It judges in this order — **secret, port, list, and only then
resolve** — so a refused name is never looked up; it refuses with 403, records the host, and otherwise splices bytes
without terminating TLS (no certificate, nothing read). The firewall of the isolation option then has one task: refuse
every outbound TCP or UDP connection of the slot that is not to loopback or the Unix socket, so the proxy is the only
TCP way out.

**The proxy is a door of its own (C14).**

- *Per-job secret.* It listens on `127.0.0.1:<port>` in the runner process; loopback is shared between slots (ADR
  0014 §1), so without a secret slot 2 could use slot 3's proxy and list and pollute its report. The job's proxy URL
  carries `tcx_` + 43 base64url characters (256 bits): `HTTPS_PROXY=http://job:tcx_…@127.0.0.1:<port>`, `HTTP_PROXY`
  the same, `NO_PROXY=127.0.0.1,localhost,::1`; the proxy answers 407 to any request whose `Proxy-Authorization`
  does not match in constant time. The `tcx_` prefix is known to `@shared/redaction` (strict and loose), so a tool
  that prints the proxy URL into the job's output is masked by the event redactor; the secret is never in argv
  (arguments are visible to every uid, **Verified** C14) and dies with the job. A Unix-socket listener in `sock/` is
  offered for clients that can use one.
- *Only global unicast, as an allow rule.* The proxy runs as `_tcrunner`, outside pf, so it is where a job would aim
  at the host, the LAN or a cloud metadata address. After the list check it resolves and passes an address only if it
  is **global unicast** and **not inside a network the host itself is on** (LAN devices have global IPv6 addresses);
  everything else — loopback, link-local, private, CGNAT, multicast, ULA, `0/8`, `192.0.0/24`, `198.18/15`, `240/4`,
  `::`, `64:ff9b::/96`, `2002::/16`, `2001::/32`, `fec0::/10`, v4-mapped forms and whatever else is not global — is
  refused, in both modes. It connects to the exact address it checked, never re-resolving (DNS rebinding). An IP
  literal as the CONNECT host is refused.
- *Ports.* 443 only; 80 only for a host the owner marks `insecure: true` (expected: none).
- *Resource limits.* At most 64 open tunnels and 16 pending CONNECTs per job (503 beyond), a 30 s connect and a
  10 min idle timeout, no buffering beyond the socket's own. **Only authenticated connections count towards a job's
  limits**: any uid can open idle connections to the port, which would otherwise take a neighbour's places. An
  unauthenticated connection has 5 s to send its header and counts against a separate runner-wide cap; the port is
  ephemeral, never predictable. What stays is load on the one process (RR27).

**macOS `user` backend: the pf shape.** `/etc/pf.conf` evaluates `anchor "com.apple/*"` and nothing else, and loads
only `/etc/pf.anchors/com.apple` (**Verified** `cat /etc/pf.conf`); a top-level anchor of our own would load and never
be evaluated.

| Shape | How | Trade-off |
| ----- | --- | --------- |
| **Sub-anchor under Apple's wildcard** (chosen) | `pfctl -a com.apple/com.team-console.jobs -f <prefix>/pf/jobs.conf` from a LaunchDaemon `com.team-console.pf` at boot, plus `pfctl -E` (reference-counted enabling, **Verified** the file's comment) | Apple's namespace; an update that replaces `/etc/pf.conf` keeps the wildcard line, and Apple's services add and remove their own sub-anchors there without flushing ours (**Verified** the same comment); if Apple renames the wildcard, the probes below catch it |
| A line in `/etc/pf.conf` | `anchor "com.team-console"` appended | the file has been replaced by updates (via search); a system file at install; rejected |

The rules, rendered per installed slot uid by `install` from a template like the sudoers rule, root-owned under the
root-owned prefix and listed in `assertAllowedPaths` (**Verified** `install.ts:513`): `block return out quick proto
{tcp udp} from any to !127.0.0.0/8 user _tcjobN` and the IPv6 twin (`to !::1`), for each of the five users; `block
return` so a refused client fails at once. N2 also tries, for ADR 0014's RR24, a tag by the sending slot and a block
on `lo0` for another slot's listener (**Documented** `man pf.conf`: for incoming packets to the host itself `user` is
the listener's user; **Assumed** the tag survives loopback).

**Proven means probed, before every claim that declares `enforced`.** The runner runs `job-exec` as **every healthy
slot user** (the rules are per uid, so slot 1 proves nothing for slot 3) to connect TCP over IPv4 and IPv6 and send
UDP to a fixed public address (`1.1.1.1:443`, `[2606:4700:4700::1111]:443`, UDP 53) and expects each refused at once
**by the filter**, while a **control connection from the runner itself** to the same target succeeds — so an offline
Mac is never read as filtered. `enforced` is declared only when every healthy slot passed. **While an `enforce` job
is live the probe repeats with the heartbeat** (60 s): a slot that gets through means the filter is gone, so the
runner stops its live `enforce` jobs, emits a notice and declares `report`; a failed control connection proves
nothing and changes nothing. Loopback from the slot must succeed. The same probes run at install (plus `pfctl -a …
-s rules` as root) and in `self-check`. A probe is two connects and a datagram per slot, plus the control and
loopback connects; once a minute, so the cost is small. The daemon also writes a root-owned, world-readable status
file (`<prefix>/pf/status`: `pfctl`'s exit code and time), since `pfctl -s` needs root (**Verified** Permission
denied); the probes, not the file, are the proof.

### 3. What the firewall misses on the `user` backend (RR25, Medium)

pf by uid matches TCP and UDP sockets the slot owns and **nothing else** (**Documented** `man pf.conf`: `user` is
ignored for other protocols). Open, and tested and listed by N2 in the runbook:

- **DNS**: `getaddrinfo` asks `mDNSResponder` over `/var/run/mDNSResponder`, a world-writable socket (**Verified**
  `srw-rw-rw- root daemon`), and the daemon queries under its own uid. A job can leak data in query labels even under
  `enforce`. Nothing reasonable closes it here: blocking the daemon's uid breaks the Mac's DNS; a Seatbelt deny is
  deprecated and collides with Claude Code's sandbox; macOS has no per-uid resolver policy. The proxy resolving on the
  job's behalf removes the *need* to resolve, not the ability.
- **ICMP**: an unprivileged process opens ICMP sockets (**Verified** C14) and `user` does not apply to them.
- **System services that connect under their own uid**: `nsurlsessiond`, `trustd`, `automountd` are running
  (**Verified** C14); **Assumed** that a job can make them fetch for it (a network mount, a certificate URL); N2
  tests.
- **Loopback relays**: a service of the login user or of another slot that forwards (RR28, Medium). This one matters
  when `report` and `enforce` projects share a runner: a compromised dependency present in both can relay the
  `enforce` job through the `report` job's open proxy. **`enforce` therefore holds only while no `report` job runs
  beside it.** The claim does not keep the two apart, because a steady flow of `report` jobs would starve the
  `enforce` project; the Team page says it in words and names the other projects of the runner still on `report`,
  and the advice is to switch all projects of one Mac together.

All of these are closed by `container`/L4 (N4). The owner question 4 asks whether this set is acceptable on the Mac.
IPv6: rules in both families. UDP and QUIC: a CONNECT proxy is TCP; HTTP/3 falls back to TCP; WebRTC, mDNS, NTP from a
job are gone, acceptable. **SNI vs CONNECT host**: a client may send a ClientHello with another SNI to a front serving
both (domain fronting through an allowed CDN); N1 splices only, N3 peeks the SNI (no decryption) and requires it to
equal the CONNECT host or be absent. **Loopback** is always allowed: a job's dev server, Miniflare, Playwright's
browsers, the e2e stack's fakes (**Verified** `apps/console-e2e/src/stack/stack-ports.ts`).

### 4. Where the list lives, who may change it, validation

- **Never from the repository.** A `project.yml` or `.mcp.json` key would let the pull request under review grant
  itself a host. The list is the owner's, in the console, like the gates (ADR 0009: `project.yml` is import-only).
- **In team config.** `team-config/v1` gains an optional member `network`: `{ "egress": "report" | "enforce",
  "hosts": [{ "host": "<name>", "insecure"?: true }] }`, `TEAM_CONFIG_BOUNDS.networkHosts.max = 50`. A contract with
  fixtures: new `apps/api/fixtures/team-config/*.json` cases and a plugin lock bump (**Verified** CLAUDE.md "Team
  configuration"). Edited on Settings › Team through the same `PUT` with `If-Match` (422 `team-config-invalid`,
  `field: network.hosts[3].host`); every change is a revision with diff words; a member sees text. Saving `enforce`
  while `projects.dispatch = 'actions'` is 422 `network-egress-actions`, and switching the dispatch to `actions` while
  the config says `enforce` is 422 the other way (RR29: the setting never promises what is not there).
- **Validation** (`checkNetworkHosts` in `@shared/contracts`): after `withoutInvisibles`, lowercase ASCII LDH labels,
  1–253 bytes, no scheme, path, port, userinfo or trailing dot, no IP literal; non-ASCII converted to and stored as
  `xn--`, a label mixing scripts refused (**Assumed** a small confusables check suffices, N1); at most one leading
  `*.`, only when typed in Settings, matching one or more labels under the domain and never the apex; a wildcard whose
  remainder has fewer than two labels, or is on the **shared-hosting list** (`workers.dev`, `pages.dev`, `github.io`,
  `githubusercontent.com`, `vercel.app`, `netlify.app`, `herokuapp.com`, `amazonaws.com`, `cloudfront.net`,
  `blob.core.windows.net`, `storage.googleapis.com`, `web.app`, `firebaseapp.com`, `r2.dev`, `ngrok.io`,
  `ngrok-free.app`, `trycloudflare.com`; a constant in the contract), is refused; `localhost`, `*.local`, `*.arpa`,
  `*.internal`, `*.onion` refused. Duplicates are one.
- **The base list** — what a job needs; report-only confirms each before `enforce` is offered:

  | Host | Why | Mark |
  | ---- | --- | ---- |
  | `api.anthropic.com` | the Claude Code session | **Documented** (code.claude.com network-config) |
  | the project's git host: for GitHub `github.com`, `api.github.com` | clone, push, `gh` | **Verified** in the plugin's `pr` and `backlog` scripts |
  | `codeload.github.com`, `objects.githubusercontent.com` | tarballs and release assets some installs fetch | **Assumed**; N1's report decides |
  | `registry.npmjs.org` | `npm ci` | **Verified** `npm config get registry` |

  Deliberately **not** in the base, each **Documented** on the same page as a Claude Code host:
  `storage.googleapis.com` (any bucket: an exfiltration target; listed for the native installer, which a job never
  runs), `claude.ai`, `platform.claude.com`, `sso.claude.com`, `hcaptcha.com`, `challenges.cloudflare.com`
  (sign-in), `downloads.claude.ai` (installer), `statsig.anthropic.com` and the Datadog intake hosts (telemetry; the
  job env sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, **Assumed** to cover Statsig; N1's report shows it). If
  N1 shows a session failing without one, it is added with the reason recorded here.
- **A job may only propose.** No route lets a job write `network.hosts`; a refused host reaches the owner as data
  (section 6).

### 5. What breaks, and which hosts

- `npm ci` here: the registry, plus binary downloads — Playwright browsers from `cdn.playwright.dev` /
  `playwright.download.prss.microsoft.com` (**Documented** via a Claude Code sandbox issue; `PLAYWRIGHT_DOWNLOAD_HOST`
  overrides), esbuild/sharp/workerd as optional npm dependencies (fine). pip: `pypi.org`, `files.pythonhosted.org`
  (**Assumed**). Homebrew: a job should not install software; proposable.
- Wrangler and Miniflare: workerd from npm; `wrangler deploy --dry-run` **Assumed** offline (N1 sees it).
- Browser tests: loopback keeps working; the e2e suite fails on any request off the app origin anyway (**Verified**
  CLAUDE.md "E2e").
- The agent's research: **WebSearch** runs server-side on the API (**Documented** Anthropic docs, `web_search`) and
  keeps working; Claude Code's **WebFetch** fetches from the client after a safety check (**Assumed**; N1's report
  shows it). Under `enforce` a fetch to an unlisted host fails and the tool error says so.

### 6. How a refused host reaches the owner, and how the owner approves

- **Record.** The **runner** (never the job) emits a `notice` event `{ network: { mode, refused: [{ host, count }] }
  }`: the host as checked text, the count, never the URL path, query, port or body; at most
  `NETWORK_REFUSED_HOSTS_MAX` (20) distinct hosts per job, the rest `other`; flushed with the job's event batch at
  most once a minute and at finish (**Verified** `apps/runner/src/jobs/event-queue.ts`). A job's own events through
  the socket **may not carry a `network` member** — the runner refuses them as it refuses `limits` on a job's
  heartbeat (a job can post `events`, **Verified** C14 `router.ts`), so a job cannot put a host before the owner by
  forgery; it can still cause a real refusal, which is why the host stays untrusted text: interpolated with
  `dir="auto"`, never a link, never in a push.
- **Where.** The job card's event tail, and one Needs-you row per project «Задания просили доступ к N адресам»
  (inbox kind `network-refused`, last 7 days, `canManage` only) opening a sheet with hosts, counts and job kinds —
  never prompt or output. Under `report` the row says «пока только наблюдение».
- **Approval is a confirm.** Choosing a host opens `Sheet.confirm` that shows the **whole host** in a code block,
  nothing emphasised (bolding the registrable part would show the platform and hide the attacker's label), its
  Unicode rendering when it is `xn--` with the warning «имя содержит не-латинские символы», a warning «общий
  хостинг: этот адрес может принадлежать кому угодно» when its suffix is on the shared-hosting list, the count and
  job kinds, and a checkbox «Я проверил(а), что этот адрес нужен проекту». Only the **exact host** can be approved
  from a proposal — never a wildcard, never a parent domain. Confirming `PUT`s the team config with the host
  appended (ordinary revision, audit, `If-Match`; a 412 shows the conflict banner). There is no approvals table: the
  revision is the record. «Скрыть» hides the host from the row for 7 days on the device only (`localStorage`, like
  `AnsweredItems`). Residual Low–Medium: the owner can still approve a bad host.
- A job never learns the outcome; the next job reads the new config through its claim's `teamConfig`.

### 7. Fail closed: an `enforce` project runs only where the filter is proven, in every admission path

The runner declares on every claim body `egress: 'enforced' | 'report'` — `enforced` only when section 2's probes
passed just before, or on `container` with the internal network up. The claim admits a job of a project whose
current config says `enforce` only to a runner that declared `enforced`: one term in the family of `accessSources`,
`(json_extract(tc.config, '$.network.egress') IS NOT 'enforce' OR json_extract(me.capabilities, '$.egress') =
'enforced')`, over the `team_configs tc` the claim already joins (**Verified** `jobs.repo.ts:839`), the declaration
stored before the claim reads it (**Verified** the pattern `runner-jobs.ts:239-256`). The same term goes into
**`markDispatched`** and the **OIDC exchange** (C14), so an Actions path cannot admit what the pull claim refuses —
and the 422 of section 4 keeps `enforce` and `actions` apart in the first place. The job waits visibly:
`JOB_HELD_REASONS` gains `egress-filter`, the job card says «ждёт раннер с сетевым фильтром», the runner card
«сетевой фильтр не активен» with the fix line. The runner sends `egress` only once `/runner/self` advertises it, as
ADR 0014 §6 does for `slots`: an older console refuses unknown claim members (422). Nothing silently runs open.
Under `report` the term admits every runner.

### 8. Rollout

1. `network.egress` defaults to `report`: the proxy and env are set; an unlisted public host **passes** through the
   proxy and is recorded. The firewall step may or may not be installed; **once pf is loaded it is per uid, not per
   project, so it also stops a client that ignores the proxy in a `report` project** — fail closed, and the Team page
   and the runner card say so («фильтр загружен: обход прокси блокируется и в режиме наблюдения»). Clients that
   ignore the proxy are not seen while pf is absent: the known blind spot, stated.
2. After a sprint of reports the owner switches a project to `enforce`; section 7 holds it to proven runners.
3. The `actions` dispatch stays `report` by construction (section 4).

### 9. What this must not block

#1559 and #1560 are untouched: the proxy is per job and dies with its registry entry; an all-slots kill closes every
proxy. ADR 0014's slices do not depend on this ADR; N2's root step is added to the same `install --yes` as 0014 S1b
when they land together.

## Slices

Acceptance rows point at C14's "Mitigations by phase" rather than repeating it.

| # | Slice | Size | SECURITY | Acceptance |
| - | ----- | ---- | -------- | ---------- |
| N1 | **Contract and report-only proxy.** `network` member, `checkNetworkHosts` (punycode, shared-hosting list, wildcards from Settings only), fixtures and lock bump; the base list; the per-job proxy (`tcx_` secret in `@shared/redaction`, order secret → port → list → resolve, global-unicast allow rule minus the host's networks, limits); env vars + `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`; the runner's `notice` and the refusal of a job-posted `network` member; the Team page shows the list, mode fixed at `report`. | M | yes | C14 "ADR 0015 N1" row; specs on `none`: an allowed host passes; **an unlisted public host passes and is recorded** with the host only; a wrong or missing `Proxy-Authorization` → 407; a host resolving to `127.0.0.1`, `10.0.0.5`, `169.254.169.254` or a LAN address of the host is refused in report mode too and never looked up before the list check; port 25 refused; with 100 idle loopback connections from another process the job still gets a tunnel; a URL path never appears in an event or log; `tcx_` masked by the redactor; a host with path, port, IP, trailing dot or mixed scripts is 422 with `field`; a job's event carrying `network` is refused; a job cannot `PUT` team config. |
| N2 | **The firewall on macOS `user`.** Sub-anchor and daemon templates per slot uid, install steps, the probe set (TCP v4/v6, UDP, with the runner's control connection) at install, in `self-check` and before each `enforced` claim; the `egress` declaration; the `lo0` tag trial for RR24; the report-mode wording. | M | yes | C14 "ADR 0015 N2" row: probes `in` and `out` on both families with a control connection; ICMP, DNS, `nsurlsessiond`, `trustd`, network mounts and loopback relays tested and listed in the runbook; the `lo0` tag trial recorded; with the daemon unloaded, or one slot's rule missing, the runner declares `report`; unloading it under a live `enforce` job stops that job; `report` with pf loaded described to the owner. |
| N3 | **Enforce.** `egress: enforce` in the proxy; the claim body's `egress` accepted and stored; the term in the claim, `markDispatched` and the OIDC exchange; `egress-filter` hold; the 422 pair for Actions; the Needs-you row and the confirm; the SNI check; the console text on what the list does not stop and on `report` projects sharing the runner. | M | yes | C14 "ADR 0015 N3" row; e2e: the row to the owner and not a member; the confirm shows the whole host, warns on a shared-hosting suffix and refuses a wildcard; an `enforce` project's job is not claimed, dispatched or exchanged for a `report` runner and shows `egress-filter`; saving `enforce` on an `actions` project is 422 and the reverse; a ClientHello naming another host is refused and recorded under the SNI host. |
| N4 | **`container` and Linux.** Per-job internal network with the proxy as the only route and no resolver but the proxy's; ICMP refused; nftables/pasta notes; runbook. | M | yes | C14 "N4": no route and no resolver but the proxy; ICMP refused; the Linux one-command install documents the equivalent. |

Order with ADR 0014: **S1a → S1b → S2 → S1c → S3 → N1 → N2 → S4 → N3 → S5 → S6 → N4.** N1 does not need slots;
N2 needs the slot uids final (S1b).

## Rejected alternatives

| Alternative | Why not |
| ----------- | ------- |
| Proxy env variables alone | advisory; kept as the mechanism, not the control |
| The allow-list in pf by IP | names move between IPs and CDNs; pf has no names |
| A top-level pf anchor of our own, or editing `/etc/pf.conf` | never evaluated (**Verified**); or a system file updates replace |
| Seatbelt network rules | address/port only; deprecated; nesting breaks Claude Code's sandbox |
| A TLS-intercepting proxy with a CA | sees every byte of every job, the subscription token included |
| A deny list of private ranges in the proxy | misses ranges (C14 lists eight); an allow rule for global unicast cannot |
| The list in `project.yml` / `.mcp.json` | the PR under review grants itself hosts |
| A separate approvals table | the revision already is the record |
| Fallback to report-only when the filter is missing | fail-open; the claim term holds the job visibly instead |
| One-tap approval; the registrable part in bold | a host chosen by untrusted code is a phishing path; bold shows the platform and hides the attacker's label |
| Blocking slot-to-slot loopback or DNS with pf | DNS goes through `mDNSResponder`'s uid; the loopback listener rule is N2's trial, else L4 |
| Enforce from day one | report-only shows what breaks first |

## Questions for the owner

1. **Default mode for new projects after the trial sprint.** Recommendation: `enforce` for console-tracker projects,
   `report` for GitHub-Issues projects, per project in Settings › Team; but switch all projects of one Mac together,
   since a `report` job beside an `enforce` job opens it (RR28).
2. **Research tasks under `enforce`.** WebFetch to an unlisted host fails; recommendation: accept, add hosts from
   the Needs-you row; WebSearch keeps working.
3. **The SNI check (N3)**: recommendation yes, else an allowed CDN is an open front.
4. **What the filter leaves open on the Mac** (RR25: DNS, ICMP, system services that connect under their own uid,
   loopback relays). Nothing reasonable closes them without containers. Recommendation: accept for your own
   projects, named in the threat model; untrusted work goes to the `container` backend (N4, whose Linux part is
   still entirely unproven).
5. **GitHub Actions dispatch never enforces** (the two settings exclude each other). Recommendation: say so on both.

## Consequences

- Every job gets a proxy URL with a `tcx_` secret and two env variables; tools that ignore proxies fail under
  `enforce` — and under `report` too once pf is loaded — and show by name in the report.
- `team-config/v1` grows one optional member; the plugin's lock bumps once; `JOB_HELD_REASONS` gains `egress-filter`;
  the claim, `markDispatched` and the OIDC exchange gain one capability term; two 422s keep `enforce` and `actions`
  apart.
- The install gains one root-owned anchor file, one status file and one LaunchDaemon; `assertAllowedPaths` grows.
- C14's rows RR25, RR26, RR28, RR29 are the recorded residuals; the runbook lists what N2 found open.
