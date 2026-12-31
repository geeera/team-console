# Runner — install, enrol, GitHub Actions, the runner key, role keys, credentials, pause, update, revoke and the manual isolation check

The runner runs on the customer's machine and claims jobs from the console. It runs each job as a separate
locked-down user (`user` backend, macOS) or in its own container (`container` backend). `none` is for local
fixtures only. Decisions referenced are those of the architect note on #468 (ADR 0008); threat-model rows are from
`docs/security/`. Commands below use `<v>` for a release version (`0.1.0`) and `<platform>` for one of
`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`.

## Get a release and verify it (both backends)

Releases are built only by `.github/workflows/release-runner.yml` from a `v*` tag, which only the owner can create
(threat model C11 rows 1–2). Each release has one tarball per platform. Every tarball holds the same JavaScript:
`team-console-runner.mjs`, `bin/job-exec`, the `bin/team-console-runner` launcher and a `SHA256SUMS` of those three
files. The release also has a `SHA256SUMS` of the tarballs and a build-provenance attestation for each tarball. There
is no `curl | sh` path. Download, verify, and only then extract.

You need the GitHub CLI (`gh`, https://cli.github.com) and `gh auth login` once. `gh attestation verify` reads the
attestation through the GitHub API.

```sh
gh release download v<v> --repo geeera/team-console \
  --pattern 'team-console-runner-<v>-<platform>.tar.gz' --pattern SHA256SUMS
gh attestation verify team-console-runner-<v>-<platform>.tar.gz --repo geeera/team-console \
  --signer-workflow github.com/geeera/team-console/.github/workflows/release-runner.yml \
  --source-ref refs/tags/v<v> --deny-self-hosted-runners
grep ' team-console-runner-<v>-<platform>.tar.gz$' SHA256SUMS | shasum -a 256 -c
```

Do not go on unless `gh attestation verify` prints `✓ Verification succeeded!`. A failure means the file was not
built by that workflow from that tag. Delete the file and report it.

Extract the tarball into a root-owned directory. The default is `/usr/local/lib/team-console-runner`. The tarball is
flat, so it extracts straight into that directory:

```sh
sudo install -d -o root -m 0755 /usr/local/lib/team-console-runner
sudo tar -xzf team-console-runner-<v>-<platform>.tar.gz --no-same-owner -C /usr/local/lib/team-console-runner
sudo /usr/local/lib/team-console-runner/bin/team-console-runner version    # prints <v>
```

**Node.js ships in the release (#634 PR 5).** Each tarball holds that platform's `node` (pinned in
`apps/runner/node/node-release.json`, verified in the release workflow against Node's signed `SHASUMS256.txt` and the
committed release keys), listed in the tarball's `SHA256SUMS` with the other files. Homebrew's node is no longer a
dependency of the runner; it stays a toolchain choice for jobs. The launcher starts node with `--disable-sigusr1`, so
no process of the runner's user can open the runner's inspector with `kill -USR1`.

Which node the launcher runs: `<prefix>/node`, else `node` on `PATH`, else `/opt/homebrew/bin/node`, else
`/usr/local/bin/node`. **Run as root** (`sudo …/bin/team-console-runner …`), it runs only `<prefix>/node`, and only when
root alone can change it: the file and every directory up to `/` root-owned and not writable by group or others,
after every link is resolved. It runs that resolved path and never falls back to another node, root-owned or not; it
stops with exit 126 (#778, S2). The same holds for `team-console-runner.mjs`, the release directory itself and
`bin/job-exec`, which the sudoers rule hands out (#894); on macOS no ACL entry on any of them, or on a directory above,
may let anyone but root write (`ls -le` shows them; remove one with `sudo chmod -a# <n> <path>`).

As root it starts node through `/usr/bin/env -i` with only this environment (#894), so `OPENSSL_CONF`, `LD_PRELOAD`,
`LD_LIBRARY_PATH`, `NODE_OPTIONS` and the like from the caller cannot load code into root's node:

| Variable | Why root's node keeps it |
| --- | --- |
| `PATH` | Always `/usr/sbin:/usr/bin:/sbin:/bin`, whatever the caller's. The launcher itself runs every command by full path. |
| `HOME` | The default `TC_RUNNER_HOME` is under it. sudo sets it. |
| `TC_*` | The runner's own settings: `TC_RUNNER_HOME`, `TC_ENROL_CODE`, `TC_ENROLMENT`, `TC_RUNNER_KEY_STORE`, … Only those sudo itself lets through; see below. |
| `LANG`, `LC_*`, `TERM` | The locale and the terminal of `setup` and `claude setup-token`. |
| `SUDO_USER`, `SUDO_UID`, `SUDO_GID` | `setup` opens the sign-in page in the browser of the user who ran sudo. |

A value that holds a newline is dropped. Run as your own user, the launcher passes your environment through
unchanged. A release older than 0.2.0 ships no node and so cannot run as root: update it first.

**Which `TC_*` variables reach root under sudo (#900).** The launcher keeps every `TC_*` it is given, but sudo decides
what it is given. With the default `env_reset`, sudo drops the `TC_*` variables of your shell:

| How it is set | Reaches root's node |
| --- | --- |
| `export TC_RUNNER_HOME=…` (or `TC_X=… sudo …`), then `sudo …/team-console-runner …` | No. sudo drops it before the launcher starts. This is why `setup` and `enrol` under sudo take `--enrolment` and `--code -` and not `TC_ENROLMENT` / `TC_ENROL_CODE` from your shell. |
| On sudo's command line: `sudo TC_RUNNER_HOME=… …/team-console-runner …` | Yes, as written. |
| `sudo --preserve-env=TC_RUNNER_HOME …` or `sudo -E …` | Yes, with the value your shell holds. |
| A `Defaults env_keep += "TC_*"` line in sudoers (not in the default file; do not add one) | Yes, every time. |

A `TC_*` that does reach root is passed to root's node as it is, with no further check. Most of them are data
(`TC_RUNNER_HOME`, `TC_ENROL_CODE`, `TC_ENROLMENT`, `TC_RUNNER_KEY_STORE`, `TC_CONSOLE_URL`, `TC_CONSOLE_AUDIENCE`,
`TC_INFERENCE_API_KEY`). One names a program: `TC_CLAUDE_COMMAND`, which `run-once --oidc` runs as the Claude Code
CLI. Setting it under sudo runs that program as root, so only the caller who already is root can do it, and no step
in this runbook does. Never pass a `TC_*` under sudo that you did not type yourself.

**`sudo … team-console-runner update` refuses.** Because root's `PATH` is fixed, a Homebrew `gh` is not on it, and
`update` does not run a `gh` the login user could replace. The refusal says so: "update as root runs `gh` only from
root's PATH (/usr/sbin:/usr/bin:/sbin:/bin) and could not run one there … A root-owned install is updated by hand".
`gh` is installed; nothing needs installing. Update a root-owned `user` backend install by hand, as
"Update (decision 10, RR13)" › "`user` backend" below says (download, `gh attestation verify` as your own user,
`sudo tar`).

`install --backend user` refuses a directory, bundle, `job-exec` or `node` that is not root-owned or that anyone else
can write, and, once `update` has run, a `releases/` directory or a `current` link (and the release it names) that is
not root's alone (#884), because the sudoers rule and the LaunchDaemon name those files. `current` must name a release
directly in `releases/` (#894). On macOS it also refuses any of them that carries an ACL entry letting anyone but root
write (#894, read with `ls -lde`). The same holds for every directory above the release directory and above each link
target, up to `/` (#900), as the launcher checks at each root start, so a bad prefix or a bad directory above it
fails at install and not at the service's first start; `self-check` reports the same as L3-8. The refusal names the
path to fix. For `current` it also names the reason (#900): `is a directory, not a link` (or `a file`), `is a link
owned by uid <n>, not by root`, `is a link, but …/releases does not exist`, `is a link that leads nowhere`, or `points
to <path>, which is not directly in …/releases`. Run `install --dry-run` first. It lists every step and changes
nothing. Then run the same command with `--yes`. Run the launcher by its full path, or put
`/usr/local/lib/team-console-runner/bin` on `PATH`. Do not symlink the launcher elsewhere, because it finds the bundle
relative to its own path.

### The container image

The release notes name the image by digest: `ghcr.io/geeera/team-console-runner:<v>@sha256:<digest>`. Always use
the digest. The runner refuses an image that is not pinned by one. The image is signed with cosign keyless and
carries a build-provenance attestation from the same workflow. Verify either one:

```sh
cosign verify ghcr.io/geeera/team-console-runner@sha256:<digest> \
  --certificate-identity https://github.com/geeera/team-console/.github/workflows/release-runner.yml@refs/tags/v<v> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/geeera/team-console-runner@sha256:<digest> --repo geeera/team-console \
  --signer-workflow github.com/geeera/team-console/.github/workflows/release-runner.yml
```

## `user` backend (macOS) — the owner's Mac (#576)

### One command: `setup` (#634)

On Settings › Runners › Add runner the console makes an enrolment request (an id, not a secret) and shows the command
for it. Run it in Terminal on the Mac, as an admin:

```sh
sudo /usr/local/lib/team-console-runner/bin/team-console-runner setup --url https://<console> --enrolment <request id>
```

`setup` runs these steps in order. Each step is safe to repeat; `--only <step>,<step>` re-runs some of them after a fix.

| Step | Runs as | What it does |
| --- | --- | --- |
| `install` | root | With `--release <tarball> --sha256 <sum>`: copies the downloaded tarball into a root-owned 0700 directory, checks the copy against the sum the console showed, and installs from that copy into `/usr/local/lib/team-console-runner` (R-ONE-1). Then applies the installer's plan below (users, home, sudoers rule, managed settings, LaunchDaemon). |
| `enrol` | `_tcrunner` | Makes the runner key and binds it to the request. Prints the account and a fingerprint `ABCD-EFGH`: compare it with the one in the console, then press «Подтвердить» there. Nothing is written until you approve. If the terminal says **the request is already taken by another machine**, press «Отклонить» and start again with a new request. Skipped when the Mac is already enrolled. |
| `toolchain` | root asks, `_tcjob` proves | Finds `claude`, `git` and `node` (Homebrew, `/usr/local/bin`, `/usr/bin/git`). A tool counts only when `_tcjob` can run `<tool> --version` with an empty environment and no file or directory on its path is writable by group or others. A `claude` under a user's home is refused: install it system-wide (`brew install --cask claude-code`). Writes `toolchain` into `config.json`. |
| `credential` | `_tcrunner` | Runs `claude setup-token` with your terminal for the sign-in; the sign-in page opens in your browser. The token is captured into `credentials/claude-setup-token` (0600) and never shown: nothing of what the CLI prints after the token reaches the terminal. Root never sees it. A wrapped, doubled or wrong-kind token is refused and nothing is written; run `setup --only credential` again. An existing token is kept unless you pass `--replace-credential` (revoke the old one at claude.ai first). `--credential api-key` asks for an API key with echo off instead. |
| `service` | root | `launchctl bootstrap` (or `kickstart -k` when it is already loaded). |
| `check` | root, with `_tcrunner`'s half | `self-check`, below. |

**`self-check`** (also `sudo … team-console-runner self-check` on its own) prints one line per check and ends with
«Готово: раннер «<name>» на связи» or the first item to fix: the config and the key load as `_tcrunner`; the console
accepts the key (`GET /runner/self`) and the version is not below its minimum; the service is running and keeps its
pid past its first claim; the credential file is `_tcrunner`'s, 0600, and its length is sane (the value is never
read), and every project the runner serves fits its kind; `claude`, `git` and `node` run as `_tcjob` (a `warn` names a
tool another user owns, see S2 below); and the L3 checks 1–4 and 8: `_tcjob` has home `/var/empty` and shell
`/usr/bin/false`, neither user is an admin, the home is 0710 with `credentials` and `logs` 0700 and no symlinks,
`_tcjob` cannot list it, `_tcjob` may use neither `crontab` nor `at`, the managed settings are root's and unchanged, `_tcrunner` has exactly the one sudoers rule,
and the release files are root's alone. L3 checks 5–7 need a running job: see the manual check at the end.

An already enrolled Mac (the owner's «Mac»): `sudo … setup --only toolchain,credential,service,check`.

**Runner check (#1059).** Every claim declares `checks: ["smoke"]`; a «Проверить» on the console is picked up by the next poll (never beside a job) and runs `toolchain.claude --version` through the backend in a fresh sandbox (`container`: no mount, `--network none`) with only `PATH`, `HOME`, `TMPDIR`, `DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, 30 s at most; the credential is checked for presence only and never reaches the process, and only the version or a reason code is sent back. `logs/runner.log` shows `check <id> smoke: passed (claude 2.x.y, 840 ms)` or `failed (<reason>, …)` with the cause on the line before. Before Claude Code runs, the check makes an empty bare repository with the host's `git` (the runner's own `PATH`) and judges its config as a job's mirror is judged (#1613); a git whose config every job would be refused on fails the check as `host-not-ready`, and the log line before names the refused keys and their scope; the console's fix lines for a Mac (`setup --only credential,check`, `setup --only toolchain,check`) need no `--url`.

**First install from the console (#634 PR 5).** When the environment names a release that ships node, Add runner
offers one line per processor (Apple silicon `darwin-arm64`, Intel `darwin-x64`). It downloads the release from
`github.com/geeera/team-console` with `curl --proto '=https' --tlsv1.2` into a `mktemp -d` directory, checks it with
`shasum -a 256` against the sum the console names before `sudo` asks for your password, then as root copies it into a
fresh 0700 directory under `/var/root`, checks the copy again, unpacks it there and runs
`setup --url … --enrolment … --release … --sha256 …` from it; that directory is removed afterwards. The sum comes from
`RUNNER_RELEASE_SHA256SUMS`, which the deploy only accepts when it equals the release's attested `SHA256SUMS` (S1).
For a first install that trust root is the console over TLS (threat model C11, R-ONE-1, Medium until the `.pkg`). To
verify the provenance yourself instead, get the release by hand as in
[Get a release](#get-a-release-and-verify-it-both-backends) and run `setup` without `--release`.

Root's part never reads the Claude credential: every step that touches the key, `config.json` or the credential
starts as `sudo -u _tcrunner -- env -i HOME=/Users/_tcrunner TC_RUNNER_HOME=/Users/_tcrunner PATH=<system> …`, with
your terminal as its stdin and stdout. `claude setup-token` runs with a fresh 0700 `HOME` in the system's temporary
directory that is deleted afterwards, so no login state lands in `_tcrunner`'s home.

### By hand

The steps `setup` automates, for a Mac where you want to see each one:

```sh
sudo /usr/local/lib/team-console-runner/bin/team-console-runner install --backend user --dry-run
sudo /usr/local/lib/team-console-runner/bin/team-console-runner install --backend user --yes
```

**Which node the service runs (#634 PR 5, S2).** The LaunchDaemon runs the release's own
`/usr/local/lib/team-console-runner/node`, root-owned, whatever node `install` was started with, and its `PATH` is
`/usr/local/lib/team-console-runner:/usr/bin:/bin:/usr/sbin:/sbin`: no directory the login user can write, so the
login user can no longer become `_tcrunner` by replacing node (before PR 5, Homebrew's node let them). The runner's
own `git` (the mirror fetch) is therefore `/usr/bin/git`, which needs the Xcode Command Line Tools; jobs still get the
toolchain `setup` found. `job-exec run` starts the job's runner half with the same node. `run --loop` logs
`starting with node <path> (<resolved path>)` first in `logs/runner.log`.

What `--yes` does. It writes only these paths (decision 11, threat model C11):

- It creates the group `_tcjob`. It creates the users `_tcjob` (home `/var/empty`, which is root-owned) and
  `_tcrunner` (home = `TC_RUNNER_HOME`, default `/Users/_tcrunner`, primary group `_tcjob`). Both are hidden, have
  shell `/usr/bin/false` and no password. An existing user is kept, but the installer refuses one that is in `admin`.
- It creates `TC_RUNNER_HOME` as `_tcrunner:_tcjob 0710`, with `credentials/` and `logs/` at 0700. A job can only
  pass through the home to `jobs/`; it cannot list it (#599). The runner refuses to start a job
  when the home has any other mode. A home that an older release made 0750 is narrowed the next time you run
  `install --yes`. The installer refuses to go on when the home, `credentials` or `logs` is a symlink or a file, and
  it never sets a mode through a link (#598).
- It writes `/Library/Application Support/ClaudeCode/managed-settings.json` as `root:wheel 0644`. All hooks are off,
  and the runner refuses to start a job when this file is not root-owned or has changed.
- It adds `_tcjob` to `/usr/lib/cron/cron.deny` and `at.deny`, so that a job cannot leave work for later with `crontab`
  or `at` (#1567); every other line stays. If `_tcjob` already has a crontab or an `at` job, the installer ends with an
  error that names it and removes nothing; it also ends with one when a tool still accepts `_tcjob` (an allow list, or a
  deny list that is missing). The runner asks both tools as `_tcjob` before every claim and starts no job unless both
  refuse and no `at` job of `_tcjob` waits. A macOS update that puts the lists back is repaired by `install --yes`.
- It writes `/etc/sudoers.d/team-console-runner` as `0440`, checked with `visudo -c` first. It holds one rule:
  `_tcrunner ALL=(_tcjob) NOPASSWD: <prefix>/bin/job-exec`.
- It writes `/Library/LaunchDaemons/com.team-console.runner.plist`, which runs `run --loop` as `_tcrunner` with
  umask 027.

Then do these steps by hand. The installer never handles a code or a credential.

1. Enrol. Create a one-time code on Settings › Runners, then run:
   `sudo -u _tcrunner env HOME=/Users/_tcrunner TC_RUNNER_HOME=/Users/_tcrunner "$NODE" "$B" enrol --url <console> --backend user --credential setup-token --code -`.
   It asks for the code; paste it and press Enter. Settings › Runners shows the code on its own with a Copy button;
   pasting the whole command shown above it works too, because `enrol` takes the one `tce_…` code out of the line
   (two codes in the line are refused). The code is valid for 10 minutes and works once. See
   [The one-time code](#the-one-time-code) for why it is not an argument.
2. Credential. Run `sudo -u _tcrunner sh -c 'umask 077; HOME=/Users/_tcrunner exec claude setup-token'`. Then store
   the token it prints with `sudo -u _tcrunner sh -c 'umask 077; cat > /Users/_tcrunner/credentials/claude-setup-token'`
   (paste the token, then Ctrl-D).
3. Start: `sudo launchctl bootstrap system /Library/LaunchDaemons/com.team-console.runner.plist`. The runner logs to
   `/Users/_tcrunner/logs/runner.log`.

**The jobs' toolchain.** Jobs run as `_tcjob` with the `PATH` and the `claude` command from `config.json` →
`toolchain`. Without it they get `PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` and run `claude` from that
`PATH`. With Claude Code and `git` from Homebrew, set it explicitly so a job never depends on a default. Edit
`/Users/_tcrunner/config.json` as root (`sudo vi …`, which keeps its owner `_tcrunner` and mode 0600) and add:

```json
"toolchain": {
  "path": "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  "claude": "/opt/homebrew/bin/claude"
}
```

Then restart the service (`sudo launchctl kickstart -k system/com.team-console.runner`). Every tool on that `PATH`
must be readable and executable by `_tcjob`: check with `sudo -u _tcjob /opt/homebrew/bin/claude --version` and
`sudo -u _tcjob /opt/homebrew/bin/git --version`. A `claude` under a user's home (`~/.local/bin`) is not reachable by
`_tcjob`; install Claude Code system-wide (Homebrew). These tools belong to the login user too, so the S2 note above
applies to what a job runs as well.

**Which repository a project's jobs use (#1612).** Nothing to set: each claim names the GitHub repository linked to the
job's project, and the runner builds the `https://github.com/<owner>/<name>.git` address itself.

- `config.json` → `repositories` (`{"<project slug>": "<https URL or absolute path>"}`) wins when it names the project.
- The runner remembers what it accepted in `repositories.json` in its home (0600). It accepts repositories of the
  GitHub owners that `repositories` names; when it names none, of the first owner the console gave it. It follows a
  rename only when GitHub confirms it.
- `repository-changed`: the console names another repository for a known project, or GitHub knows it by another name
  (it was renamed). `repository-owner-changed`: the repository belongs to another GitHub owner. If you did not expect
  it, find out why before you do anything else. To accept it, run
  `sudo /usr/local/lib/team-console-runner/bin/team-console-runner repository accept <project> <owner>/<name>` on the
  Mac; the notice, the project's chat and the runner's check in the console show the full command for a Mac and for Linux. The command shows what the
  computer accepts now and what a yes adds, and takes nothing without a yes typed in a terminal. Compare the
  repository's name before you answer. It writes the address into `repositories`, which accepts the owner too, and the next job uses it: no restart.
  The account's owners get a notice of both refusals, at most once a day per project.
- `repository-pins-unreadable`: `repositories.json` is damaged or readable by others. Check what happened first. Removing
  the file makes the next repository of every project a first one again.
- `repository-no-access`: git was refused the repository, because it is private, renamed or gone. A private repository
  needs git access for the runner's own user, or a read token from the console (below); the address alone gives neither.

**Read tokens from the console (#1695).** Where the console gives them (off in every environment today; the switch is in
deploy-and-rollback, "Job read tokens"), the runner fetches a repository the console names with a token that reads that one
repository for up to an hour. Nothing is set on the computer. The runner's git alone gets the token, and it is revoked
before anything is copied for the job.

- Only the `user` backend asks for one. An address in `config.json` → `repositories` keeps the computer's own access.
- The job's events say which access was used: `repositoryAccess: console`, or `repositoryAccess: computer` with the
  console's reason. They say nothing while the switch is off.
- Without a token the runner uses the computer's own git access, as before. With one it uses nothing else: a fetch that
  GitHub refuses then ends the job with `repository-no-access`.
- `repository-no-access` that names the console's GitHub app: give the app access to the repository on GitHub.
- `repository-changed` for a repository that GitHub renamed: jobs start again once the console has the new name.
- Not covered: private submodules, Git LFS objects, and npm or git dependencies kept in other private places. A job
  itself never fetches: a branch that moves while it runs is seen by the next job.

## Linux: one command (#634 PR 7)

On Settings › Runners › Add runner, choose **Linux**. When the console names a runner image (release 0.2.0 or later,
`RUNNER_RELEASE_IMAGE_DIGEST`), it shows two blocks to paste into a terminal on the Linux machine. You need sudo,
systemd and podman 4 or later (`sudo apt install podman` on Debian 12 / Ubuntu 24.04). Docker is not used, and no
`docker.sock` is mounted anywhere.

1. **Prepare the machine (once).** This creates the system user `tcrunner` with no login shell, its own subordinate
   ids for rootless podman (`useradd --add-subids-for-system`, shadow 4.11 or later), and home
   `/var/lib/team-console-runner`. It writes two systemd units and starts the first:
   - `team-console-runner-podman.service` is rootless podman's API for `tcrunner`, on
     `/var/lib/team-console-runner/podman.sock` (0700 directory).
   - `team-console-runner.service` is the runner itself: `podman run … <image>@sha256:<digest> run --loop`.

   Both units run as `tcrunner` with `ProtectSystem=strict`, `ProtectHome=yes` and `PrivateTmp=yes`. The runner's
   unit also has `NoNewPrivileges=yes` and no capabilities. The podman unit cannot have `NoNewPrivileges=yes`,
   because rootless podman maps its subordinate ids through the setuid `newuidmap` and `newgidmap`. Instead, its
   capability bounding set is limited to the four capabilities those two need. Rootless podman ignores per-job
   `--memory` and `--pids-limit`, so the podman unit caps all jobs together at `TasksMax=4096` and `MemoryMax=6G`.
   To change these caps, run `sudo systemctl edit team-console-runner-podman.service`.
2. **Connect the runner.** This runs the image interactively as `tcrunner` with `-e TC_ENROLMENT=<request id>`. The
   request id is an identifier, not a secret, and it is the only value the command passes in. `setup` binds a fresh key
   to the request and prints the machine code. Compare it with the console and approve there. `setup` then asks for
   the Anthropic API key at a hidden prompt (the `container` backend runs on an API key) and writes it 0600 into
   `/var/lib/team-console-runner/home/credentials/`. It checks that the console accepts the runner and prints
   «Готово». The same line then enables and (re)starts `team-console-runner.service`.

The runner's container runs read-only with every capability dropped, as `tcrunner`'s own uid (`--userns=keep-id`). The
runner home is mounted at the same path inside, so the mounts of a job's container name host paths. Each job gets its
own container from the same image, started through `tcrunner`'s podman socket. That socket is the only runtime socket
the runner's container sees, and it is never mounted into a job.

Check and logs: `sudo systemctl status team-console-runner.service team-console-runner-podman.service` and
`sudo journalctl -u team-console-runner.service`. To replace the API key, run the connect line again with
`--replace-credential` added after `setup`. To remove the runner, revoke it on Settings › Runners, then run
`sudo systemctl disable --now team-console-runner.service team-console-runner-podman.service`, remove both unit files
and `sudo rm -rf /var/lib/team-console-runner`, then `sudo userdel tcrunner`.

A new release is a new digest. Take the new commands from Add runner and run both: prepare rewrites the units with
the new image, and on an enrolled home `setup` keeps the key and the API key and moves jobs to the new image (it does
not use the request, so close the wizard afterwards; the request expires on its own). Without a named image the
console connects Linux machines with the one-time code below.

## `container` backend (Linux, or Docker/OrbStack on a Mac)

```sh
R=<prefix>/bin/team-console-runner
"$R" install --backend container --image ghcr.io/geeera/team-console-runner:<v>@sha256:<digest> --dry-run
"$R" install --backend container --image ghcr.io/geeera/team-console-runner:<v>@sha256:<digest> --yes
```

Run these as the user the runner runs as, **not** with sudo. The installer pulls the image by digest. It creates
`TC_RUNNER_HOME` at 0700. It writes a systemd user unit (`~/.config/systemd/user/team-console-runner.service`) or a
LaunchAgent (`~/Library/LaunchAgents/com.team-console.runner.plist`). Then enrol with `TC_ENROL_CODE=<tce_…> "$R" enrol
--url <console> --backend container --image <same ref> --credential api-key|claude-config-dir [--claude-config-dir
<dir>]` (or `--code -` to paste the code at a prompt; see [The one-time code](#the-one-time-code)).

Each job runs in its own `--rm` container from that image:

- The root filesystem is read-only, every capability is dropped and `no-new-privileges` is set.
- `HOME`, `TMPDIR` and `/tmp` are on tmpfs.
- The clone is the only writable mount. The socket directory, the plugin, the managed settings and a
  `claude-config-dir` are mounted read-only. `TC_RUNNER_HOME` is never mounted.
- The job's environment reaches it on stdin, never as `-e`.

## GitHub Actions (#573, #671, #712)

With GitHub Actions no machine of yours stays on. For every queued job of the project, the console starts the
`team-console-runner.yml` workflow in the project's own repository (`workflow_dispatch`, on the default branch, with
the job id as the only input). The run exchanges its GitHub OIDC token for that one job, runs it on a GitHub-hosted
VM and exits. GitHub then discards the VM. There is nothing to install or enrol: the runner identity exists for one
job and is revoked at its `finish`.

**What it costs, and who pays.** Both costs are yours, the console pays for and sees neither:

- **GitHub Actions minutes.** One run per job, on `ubuntu-24.04`, up to 6 hours (GitHub's limit for a hosted job; the
  runner stops a job at its own `maxMinutes` first). The minutes are billed to the GitHub account that owns the
  repository, on its plan: public repositories run free, private ones use the plan's included minutes and then
  paid minutes.
- **The model's API usage**, on the Anthropic API key you put in the `team-console` Environment. Set a spend limit on
  that key's workspace in the Anthropic Console: it is the only hard cap (RR11).

### Set it up (a repository admin, once per repository)

1. **Environment `team-console`.** Settings → Environments → New environment → `team-console` (this exact name). Under
   Deployment branches and tags choose **Selected branches and tags** → Add deployment branch or tag rule → Ref type
   **Branch**, the default branch's name (for example `main`), nothing else. Do not add required reviewers: every job
   would then wait for an approval.
2. **Secret `TC_INFERENCE_API_KEY`.** In that Environment → Environment secrets → Add environment secret, name
   `TC_INFERENCE_API_KEY` (this exact name), value an Anthropic API key (`sk-ant-…`). Never make it a repository or
   organisation secret: a workflow on any branch could read those. Only the default branch can reach the
   Environment's secret.
3. **No variables (#759).** The Environment needs no variables: the console's origin and audience are written into
   the workflow file it gives you. Variables `TC_CONSOLE_URL` or `TC_CONSOLE_AUDIENCE` left over from an earlier setup
   are no longer read and can be deleted.
4. **The workflow file.** Take the file from the console: merge the pull request the console opens, or copy its
   rendering (`GET /api/v1/projects/<slug>/actions-setup/workflow`, the Copy button of the Actions setup page) to
   `.github/workflows/team-console-runner.yml` on the default branch, unchanged. Never copy
   `apps/runner/templates/team-console-runner.yml` from this repository: it is the template, with placeholders where
   the console writes its origin (`TC_CONSOLE_URL`) and the audience `team-console:<environment>`
   (`TC_CONSOLE_AUDIENCE`). Each console serves its own rendering; a file from the dev console does not run against
   production. The console checks the run's token for exactly that path on the default branch, the `team-console`
   Environment, a `workflow_dispatch` event and a GitHub-hosted runner. A copy under another name, on another branch,
   or running on a self-hosted runner is refused.

   **What the console's pull request is.** On the account owner's click the console creates a branch
   `team-console/runner-<12 characters>` at the default branch's head, commits the one file there and opens a pull
   request: "Add the Team Console runner workflow" the first time, "Update the Team Console runner to <version>" when
   your file pins older versions, "Restore the Team Console runner workflow" when your file differs in another way.
   Its body lists the three pinned versions with where to check each and the file's sha256. The console never merges
   it, never writes to the default branch, and never touches a branch it did not just create: if a branch of that
   name is already there (a leftover of an earlier attempt), delete it on GitHub and click again. It refuses to open
   a pull request that would lower a pinned version, and it opens none while one from its branch is still open. When
   the console answers that pull requests are switched off, or the app has not been granted the write permissions,
   copy the file instead: the result is the same.

   **Protect what the file can reach.** The console's app writes only to a branch of its own and opens a pull
   request, but its permissions (Contents, Workflows and Pull requests: Read and write) would let anyone who stole the
   app's key or took over the console push a workflow straight to an unprotected default branch, and a workflow on
   the default branch can read the Environment's key. So:
   - install the app with **Only select repositories**, and select only the repositories that run on the console;
   - add a **ruleset on the default branch** (Settings → Rules → Rulesets → New branch ruleset, target the default
     branch): require a pull request before merging, block force pushes and deletion, and give the console's app no
     bypass. The console's pull request flow works under that ruleset;
   - keep `TC_INFERENCE_API_KEY` **only** in the `team-console` Environment, never as a repository or organisation
     secret, and keep the Environment's deployment branch rule on the default branch alone.
5. **The console's GitHub App** is installed on the repository (it already is when the project exists) and has the
   **Actions: write** permission, which the console uses only through a token for this one repository.

   **Owner step for the console's Actions setup (#759):** in each GitHub App registration (Settings → Developer
   settings → GitHub Apps → the app → Permissions & events → Repository permissions), keep **Actions: Read and write**
   as the dispatch already needs (ADR 0008 item 9), add **no Administration** permission, and set:
   - **dev App:** **Environments: Read-only**, **Contents: Read and write**, **Workflows: Read and write** and **Pull
     requests: Read and write**;
   - **stage and production Apps, for now:** **Environments: Read-only** only. Contents, Workflows and Pull requests
     write are added with the PR that turns `ALLOW_ACTIONS_SETUP_WRITE` on there (it stays `false` until the
     workflow-PR route passes its security review), so those Apps never hold a write permission the console keeps off.

   Save, then accept the new permissions on every installation of that App (the account owner opens the
   installation's settings page, Settings → Integrations → GitHub Apps → the app → Configure, and clicks **Review
   request → Accept new permissions**). Until an installation accepts, it keeps its old permissions and the console's
   readiness check reads those items as unknown. Accepting is the same for any permission a release adds, not only
   these: a missing permission of the read token (e.g. **Checks: read**, #197) stops every repository read instead —
   see "Every repository read fails: the App's new permissions are not accepted" in
   [deploy-and-rollback.md](deploy-and-rollback.md).
6. **Switch the project.** In the console: Settings › Runners → the project → **Where jobs run** → **On GitHub
   Actions** → Save. The console refuses the switch while the project's access source is a subscription (switch it
   to an API key first) or while its placement pins a runner (choose **Any runner** first). Jobs marked "own machine
   only" still wait for a runner of yours.

### What a run does

The template's steps, in order: it checks that `job_id` is a job id (ULID) read through `env:`; gives up root for
the rest of the run (below); installs Node.js and the Claude Code CLI, each pinned by version and checksum; downloads
the pinned runner release and verifies it with `gh attestation verify` against this product's release workflow and
`v<version>` tag, as `update` does, then checks the tarball's own `SHA256SUMS`; and, as the last step, runs
`team-console-runner run-once --oidc --request-token -`. The run's log shows the job id and nothing else from the
runner; the CLI's stream goes to the job's events in the console, redacted. The template uses no action at all (no
`actions/checkout`, no `actions/cache`, no artifact), and its spec (`apps/runner/src/actions-template.spec.ts`) keeps
every one of these controls, on the template and on every console's rendering of it (the `gh attestation verify`
flags are byte-identical in all of them). To move to a newer runner release, take the console's file again once the
console ships that release: its pins move together.

### What a job on this workflow can reach (#712)

The job runs as the VM's own user, with the inference key and the run's `github.token` (`contents: read` on this
repository, it dies with the run) in reach for the length of the run (RR11). A compromised job (a prompt injection
through repository content, a malicious dependency) can therefore use the key and read the repository. Before it
starts, the template takes away the ways to reach further:

- **Root is given up first.** Every sudo rule is removed (`/etc/sudoers` admits only root, `/etc/sudoers.d` is gone),
  the Docker daemon and its socket are stopped (the `docker` group is root), and `kernel.yama.ptrace_scope` is set to
  2, so no process of the job can attach to another. The next step fails the run if `sudo -n true` still works, the
  socket is still there or ptrace is still open.
- **The OIDC request token** (`ACTIONS_ID_TOKEN_REQUEST_TOKEN`, which mints OIDC tokens of this run for *any*
  audience) reaches the runner on stdin and is removed from its environment, so the process that supervises the job
  does not carry it where the job's uid can read it (`/proc/<pid>/environ`). It then lives in that process's memory,
  with the job's console identity. The job cannot attach to that memory (ptrace scope 2), and it cannot open the
  runner's Node inspector either: without `--disable-sigusr1` (set by the launcher and by the template's
  `NODE_OPTIONS`), a `kill -USR1` from the job's uid would open the inspector on `127.0.0.1:9229` and let the job
  evaluate code inside the runner.
- **The Actions runtime token** (`ACTIONS_RUNTIME_TOKEN`, which writes the repository's Actions cache) is given only to
  JavaScript actions. The template has none, so it stays inside GitHub's runner process.

That holds as long as the VM has no local privilege escalation. GitHub's image is large and a kernel or setuid bug is
not exotic, so plan for the case where it fails:

- **Never trust this workflow in a cloud OIDC role.** Do not let an AWS, GCP or Azure role (or any other relying party)
  trust the subject `repo:<owner>/<repo>:environment:team-console`, or a wildcard subject on this repository such as
  `repo:<owner>/<repo>:*`. A job on this workflow could then mint a token that role accepts. Trust a dedicated
  Environment of your deploy workflow, and pin `job_workflow_ref` where the cloud supports it.
- **Assume a job on this workflow can write the repository's Actions cache.** A cache entry written by a run on the
  default branch can be restored by workflows on every branch. Do not restore caches in a workflow that signs,
  releases or deploys; build those from the lockfile with no restored cache.

## The one-time code (#582)

`enrol` reads the code from one of three places. Never pass it as an argument on a shared host:

- `TC_ENROL_CODE=<tce_…> team-console-runner enrol --url <console> --backend …` is the command Settings › Runners
  shows. The variable is in the process's environment, which only its own user and root can read.
- `--code -` reads one line of stdin. On a terminal it prompts first. Use it under `sudo`, which drops the caller's
  environment, or pipe the code in from a file: `… enrol … --code - < code.txt`.
- `--code <tce_…>` still works, for scripts and fixtures. Any local user can read an argument with `ps` while enrol
  runs, up to its 30 s timeout. Someone who races the request can enrol their own key with your code.

Whichever place it comes from, `enrol` takes the code out of the text (#772): the bare `tce_…` code, the whole
`TC_ENROL_CODE=tce_… team-console-runner enrol …` line from Settings › Runners, or the code in quotes all work. Text
with no code, or with more than one, is refused without repeating it. Giving both `--code` and `TC_ENROL_CODE` is a
usage error. The command never prints the code. A typed or pasted code
stays in your shell history, but it is spent by then.

## Where the runner key is kept (#585)

`enrol` generates the runner's Ed25519 key on the host. The console gets only the public half. The private half
signs every runner JWT, and with Access optional it is the runner's whole identity (threat model C4 row 1). It lives
in one of two stores:

| Host | Store | What protects it |
| --- | --- | --- |
| macOS, and the runner's user has a default keychain (a user who logs in: `container` or `none` on a Mac) | A generic-password item in that keychain: service `team-console-runner`, account `runner-key:<real path of TC_RUNNER_HOME>` (symlinks resolved), the key as base64 PKCS#8. No key file is written. | The keychain is encrypted at rest under the user's login password, so a copy or backup of the home holds no key. The item trusts only `/usr/bin/security`, the runner's reader. Any process of the same user can still run `security` while the keychain is unlocked, so the user boundary is what keeps jobs out. |
| Linux and the container host, and macOS users with no keychain, such as the `user` backend's `_tcrunner` | `TC_RUNNER_HOME/keys/runner.key`, 0600, in a 0700 `keys/` owned by the runner's user | The runner refuses a key file that is not a regular file of its own user, or that group or others can read. |

`_tcrunner` is a LaunchDaemon user that never logs in, so it has no login keychain. A keychain the runner created for
it would need a password to unlock at boot, and that password would sit on the same disk. It would protect nothing
the 0600 file does not, so the runner creates none and keeps the file. Even where a keychain exists, its decrypt ACL
trusts only `/usr/bin/security`, so any process already running as the key's owner reads it without a prompt — the
keychain's gain is encryption at rest, not a narrower reader than the 0600 file (threat model C4 row 1). The owner
decided (#585, 2026-11-16, option a) that the `user` backend's `_tcrunner` keeps the 0600 file; a root-written System
keychain item for it is option (b), tracked as #634.

`TC_RUNNER_KEY_STORE` pins the store. `keychain` refuses to enrol or start when there is no usable keychain, and never
writes a file. `file` always uses `keys/runner.key` and never calls `security`. If it is not set, the runner uses the
keychain where one exists and the file otherwise. Any other value is refused. A locked or unreachable keychain
(`security` fails, for example in a session that cannot unlock it) is refused. The runner then says which keychain
failed and does not fall back to a file.

**Moving an existing key file into the keychain.** A runner that finds `keys/runner.key` and a usable keychain moves
the key on its next start (`run`, `run-once` or `update`). It writes the item, reads it back, compares it with the
file and only then deletes the file. If it stops halfway, the next start sees the same key in both places and
deletes the file. A file and an item that hold different keys are refused, and both are kept. Revoke that runner and
enrol again. APFS gives no guarantee that a deleted file's blocks are overwritten. On a disk without FileVault,
treat a key that was ever a file as having been on disk.

**Rotating the key.** There is no in-place rotation. A new key is a new enrolment. Revoke the runner (below), remove
its key from the store it is in, then enrol again with a new code.

**Removing the key** (as the runner's user):

```sh
# keychain item (macOS)
security delete-generic-password -s team-console-runner -a "runner-key:$TC_RUNNER_HOME"
# file
rm "$TC_RUNNER_HOME/keys/runner.key"
```

`security find-generic-password -s team-console-runner -a "runner-key:$TC_RUNNER_HOME"` without `-w` shows whether
the item exists and does not print the key. Use the real path of the home there, as `pwd -P` prints it. A key the first
keychain release saved under the unresolved path of a symlinked home (on macOS `/tmp` is `/private/tmp`) is found
there too: the next start copies it to the real-path account, reads it back and deletes the old item. A home that
does not exist is reported as a missing key, not as a keychain failure. `enrol` refuses a home whose item or file still exists before it sends
the code, so a code is never spent on a home that is already enrolled.

## Role keys and signed verdicts (#1104, Phase 2-C)

A `review` job (QA, REVIEW or SECURITY on a pull request the console asked to review) ends in a verdict. The runner
signs it with a **role key**: an Ed25519 key per role (`qa`, `reviewer`, `security`) and per runner, separate from
the runner key. The console keeps a verdict as a row only when the signature verifies with a live role key of the
runner that ran that review job (`POST …/prs/:number/verdicts`, ADR 0006 "Amendment (#1102)").

**When a key is made.** Lazily, at the first `review` job of that role the runner claims (owner decision D2). The
runner generates the key, stores it, registers its public half with `POST /api/v1/runner/keys` and notes
`roleKey: registered` in the job's events. Later reviews of the role find the key live in `GET /runner/self` and
register nothing (`roleKey: live`). Enrolment, setup and the Add runner wizard make no role key.

**Where it lives.** The same store as the runner key, with the same `TC_RUNNER_KEY_STORE` pin:

| Backend / host | Store | Why the job cannot read it |
| --- | --- | --- |
| macOS, runner user with a keychain (`container` or `none` on a Mac) | Keychain item, service `team-console-runner`, account `role-key:<role>:<real path of TC_RUNNER_HOME>` | The job never runs as that user on `container`; on `none` it does, which is why `none` is for fixtures only. |
| `user` backend (`_tcrunner`, no keychain) | `TC_RUNNER_HOME/keys/role-<role>.key`, 0600, in the 0700 `keys/` | The job runs as `_tcjob`. The home is 0710 and `keys/` 0700, so `_tcjob` can pass through the home to its own socket but cannot list or open `keys/` (`role-key.spec.ts` checks it by mode bits). |
| `container` backend (Linux `tcrunner`, or Docker/OrbStack on a Mac) | `TC_RUNNER_HOME/keys/role-<role>.key`, 0600 (or the keychain item on a Mac user with one) | Nothing of `TC_RUNNER_HOME` is mounted into the job's container; the clone is the only writable mount (`container.spec.ts`). |
| `none` | As the runner key | Fixtures only. The console refuses a `none` runner on production. |
| GitHub Actions (`actions-ephemeral`) | This process's memory only, never a file | The key lives for one job (owner decision D3). The console revokes the run's identity at `finish`, and the `role_keys` trigger revokes its key with it: one revoked key row per Actions review job stays as the audit record. |

**How a job gets a signature.** The job never sees the key. It asks its socket:
`POST /ops/sign-verdict {jobToken, pr, head_sha, verdict, body_sha256}`, where `pr` is
`github:<owner>/<name>#<number>`. The runner refuses the request, with a `notice` on the job, when the token is not
that job's (`verdict-token`), the job is not a `review` (`verdict-kind`), the role is not the claim's
(`verdict-role`), `pr` or `head_sha` is not what the console bound the review to (`verdict-binding`), or the
members are malformed or `verdict` is not `approved|changes-requested` (`verdict-invalid`). It answers 503
`role-key-unavailable` when the role key could not be made ready (the job's events say why). Otherwise it fills in
the environment, job id, role, time and a fresh nonce itself, signs, and answers `{payload, signature, roleKeyId}`.
The job then submits that, with the verdict text, to `POST …/prs/:number/verdicts` through the same socket. A review job
gives one verdict: sending the same one again answers the recorded row, another one is refused with 409
`verdict-given`. The key,
the signature and the job token never appear in the runner's log or the job's events: the events carry only
`{keyAgent: signed, role, roleKeyId}`.

**Rotating a role key** (as the runner's user, like `run`):

```sh
team-console-runner role-keys rotate security
```

The runner registers a new key with `rotate: true` (the console revokes the old one in the same step), then stores it
in place of the old one. A review signed with the old key and not yet submitted is refused with 403 `verdict-key`
and fails; the next review signs with the new key.

**If the console holds another key than the runner.** When the stored key is not the role's live key and another
one is (a second process on the same home rotated it, or the keychain item was lost), the runner does not take the
role over by itself. The review's events show `roleKey: unavailable, reason: role-key-mismatch`, and its sign
requests answer 503. Run `role-keys rotate <role>` on the host that should keep signing.

**Revoking.** Revoking the runner (below) revokes all its role keys. The owner can revoke one role key with
`POST /api/v1/accounts/:id/runners/:runner/keys/:key/revoke`; the runner then makes and registers a fresh key at
the next review of that role. To stop a host from signing at all, revoke the runner. To remove a key from the host,
delete its file or item as for the runner key, with `role-<role>.key` or the account `role-key:<role>:<home>`.

**What a verdict proves, and what it does not (threat model RR16).** A verdict row proves that a `review` job of
that role, which the console enqueued for that pull request and head, ran on that runner and signed that body at
that time. It does not prove that the host is honest. The owner of a customer-owned runner host, or root on it, can
read the role keys and sign for every role. The gate bounds the **agents** — a developer job, a prompt-injected
reviewer, a leaked job token — never the account owner. That is what the gate is for: a team protecting itself from
its agents, not from itself. The customer terms say the same.

**Runner release.** Signing needs a runner release with #1104. An older runner reads a `review` claim that carries
its target (every claim since #1102) as an unexpected answer: the job lapses back to the queue once and is lost on
the second lapse. Until a release with #1104 is the console's `RUNNER_MINIMUM_VERSION`, keep review jobs to runners
that run it.

**The GitHub-era gate in a console job (since plugin 0.16.0, #1553).** Since 0.16.0 `pr gate` counts a GitHub review as a
verdict only when its edit history, read through GitHub's GraphQL API, shows it was never edited. Nothing in the
runner's network blocks that API, but a console job gets no GitHub credential, so the read fails: `pr gate` then
answers `passed: false` with `unchecked_reviews.error` set and every required role missing as `<ROLE>: no verdict that
can be checked as posted (…)`. On a project whose `gate_source` is still `github`, a console job therefore counts no
verdict and merges nothing. Since plugin 0.17.0 the run step merges nothing for such a PR, asks for no review and ends
with `next: owner`; 0.16.0's step may read it as a missing review and ask for the same reviews again on a later step or
in a new run, so do not start console runs there on a project that still vendors it. Merge such a PR from a local
session (the owner's machine, with its own GitHub sign-in), or switch the project's gate to the console (Settings ›
Team) once it is ready. Do not hand a job a GitHub token, pass one through the job's environment or open a network path
for it: that is not the fix.

## Credentials: a location or a token, and how to revoke each (RR11, decision 5)

The runner never posts a credential to the console. The console does not know which kind is configured. A Claude
OAuth credential (`setup-token`, `claude-config-dir`) is refused on hosted and Actions dispatch. Any pairing other
than the ones below is refused at `enrol` and again at every launch.

| Kind | Backends | What the job receives | Exposure | Revoke |
| --- | --- | --- | --- | --- |
| `setup-token` (`credentials/claude-setup-token`, 0600) | `user` only | A **token value**. The runner reads the file and gives it to the job user as `CLAUDE_CODE_OAUTH_TOKEN`. `_tcjob` never reads `_tcrunner`'s config directory. | It is valid for about a year. Any job can read it while it runs. | Revoke the token in claude.ai. Run step 2 of "`user` backend" again as `_tcrunner`. Replace the file. Then run `sudo launchctl kickstart -k system/com.team-console.runner`. |
| `claude-config-dir` (`--claude-config-dir <dir>`) | `container` only | A **location**. The runner bind-mounts the directory read-only at `/home/job/.claude` and sets `CLAUDE_CONFIG_DIR`. The runner itself never opens the files. | The job can read the OAuth refresh token in that directory. | Sign out of that device in claude.ai, then sign in again on the host. The old refresh token stops working. |
| `api-key` (`credentials/anthropic.key`, 0600) | every backend | A **key value**. The runner reads the file and puts it in the job's env only, as `ANTHROPIC_API_KEY`. The redactor masks `sk-ant-` in events and logs. | Any job can read it while it runs. | Rotate the key in the Anthropic Console and replace the file. Then restart the service: `launchctl kickstart -k …` or `systemctl --user restart team-console-runner`. |

## Repository config and the git environment (#639, #645, #648)

**Claude CLI launch.** Every job starts the CLI with `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` and
`--setting-sources user` (a `chat` job with `--setting-sources ''`, below). A project `.mcp.json` server therefore never starts (it did in `-p` mode with no approval), and
a branch a job checks out mid-run brings no project `env`, `enabledPlugins` or command setting into the CLI. The cost: a
repository's own `.claude/settings.json` `permissions` do not apply to a job. The launch-time refusal of command-type
project settings stays as the first line.

**A chat job's tools (#1553).** A `chat` job starts with `--permission-mode dontAsk`, may run only the plugin
commands its skill uses (`chat unanswered|thread|progress`, `chat reply --body-file -`, `chat act --body-file -`,
`chat files`, `backlog show|list`) and the CLI's
built-in read-only commands inside its clone (each part of a pipe is judged on its own, so `cat <file in the clone> | chat
reply --body-file -` runs, and a here-document runs under any quoted word unless its body has a `{` followed by a quote;
`chat act` reads the plugin's plain `name: value` form since 0.15.0, and since 0.16.0 each here-document ends with a
marker the `chat` script printed: see ADR 0011 "As built (slice 2c)"),
and has only the Bash
and Read tools (`--tools Bash,Read`): no subagents, no web, no messages to other sessions, no schedules. It loads no user settings either
(`--setting-sources ''`), because a permission rule there would add to that list. The job's `--settings` file (effort,
prompt caching) and the managed settings still apply.

**Which kinds a runner starts (#1567).** Only a kind switched on with its command list starts; today that is `chat`.
`orchestrate`, `review`, `task` and `design-revision` are refused, a list written for them or not, with `kind-not-run`
("not enabled in this runner release") until a release switches them on; `slot-pm`, `slot-dev`, `slot-qa`, `burn`,
`kickoff`, `audit`, `import` and `digest` are refused as not supported. The refusal comes before a mirror, clone or
sandbox is made. It is not a failed run: it counts neither towards the pause after three failures nor against it, and
the console keeps it for that runner until the runner starts again (#1734). While no connected runner may run a kind,
Start, Run now and the schedule do not start it and say why; after an update a waiting run goes on by itself. A kind's
list may also name its
tools, the clone-relative paths its write tools may change (`Edit(./…)`) and the paths closed to them whatever else is
open; all are compiled into the runner. `env.passthrough` variables reach `chat` jobs only.

The list for `task` is written and tested, and the kind stays refused. It holds the console commands of the `task`
skill, run from the runner's read-only plugin copy; `pr commit -m` and `pr link-pr`; `git switch -c`, `git merge
--no-edit --` and `git add|rm|mv --`; `npm ci`; and `npx --no-install nx` with `run-many -t`, `affected -t`, `lint`,
`typecheck`, `test`, `build` or `e2e`. Write and Edit change files of the clone except `.git`, `.gitmodules`,
`.claude`, `CLAUDE.md`, `.mcp.json`, `.npmrc`, `.husky`, `.vscode`, `.github` and `.product-team`: a change to those
is not a developer job's. Reading a pull request, pushing and opening one are not in it yet. It needs plugin 0.18.0 or
later.

The list for `orchestrate` is written and tested the same way, and the kind stays refused: `backlog
job|next|marker|children|list|show|move|label|link|create|dispatch` and `pr request-reviews`, with Bash and Read only.
Reading pull requests and their gate, and merging, are not in it. It needs plugin 0.19.0 or later.

Before every session of a kind with a list, fresh, resumed or restarted, the runner checks:

- **The Claude CLI version.** It runs `<toolchain.claude> --version` as the job will (same command, PATH, user and
  sandbox) and starts only on 2.1.325 or later, the version the lists were checked on and the image pins. An older,
  unreadable or silent CLI is `claude-version-refused`, naming the found and the needed version. `self-check` shows the
  same line (`claude version`).
- **The host's managed settings.** Every managed source the CLI reads must be absent or exactly the runner's
  `managed-settings.json` (hooks off, no auto-update): `managed-settings.json`, an empty or absent `managed-settings.d/`
  and no `managed-mcp.json` in `/Library/Application Support/ClaudeCode` (macOS) or `/etc/claude-code` (Linux), and on
  macOS no `com.anthropic.claudecode` configuration profile in `/Library/Managed Preferences` (device or per user).
  Anything else is `managed-settings-refused`: managed rules apply to every job and outrank its list. The `container`
  backend's CLI reads the image's folder, which the Dockerfile pins, so the host's is not judged there.

Once per job, after the clone, it checks **the clone's plugin** for a kind that names a minimum: by the same rules as for
`chat act`, `.claude/product-team/MANIFEST.json` `version` must be that release or later and the clone must match the
runner's copy (`plugin-too-old`, with the check's reason). No kind names one yet.

**The runner's git (#1371).** The runner pushes a `task` job's branch itself, on the `user` backend, and its own git reads
the job's commits for that. A `task` job is refused with `git-too-old` unless that git has the security fixes of July
2025: 2.50.1 or later, or 2.43.7, 2.44.4, 2.45.4, 2.46.4, 2.47.3, 2.48.2 or 2.49.1 within their own lines. It is the first
`git` on the service's PATH (Homebrew's, else Apple's); update it with `brew upgrade git` or the Command Line Tools.
No release starts `task` jobs yet.

**What a job reads is in its own folder (#1554).** `<runner home>/jobs/<job id>/` holds, besides the four folders below,
`plugin/<tree>/` (the plugin of the default branch, read-only), `managed-settings.json` (0444) and, on `user`,
`mirror/`: a copy of the project's mirror that takes no disk space on APFS (elsewhere it is a full copy for every job: keep `TC_RUNNER_HOME` on an APFS
volume), deleted once the job's clone is made. The runner writes them while the folder is
closed to `_tcjob` and opens it afterwards; all of it goes with the folder when the job ends. `work/` with the projects'
mirrors is closed to `_tcjob`. Claude Code's temporary files are in the job's `tmp/`, no longer in `/tmp/claude-<uid>`. Earlier
releases kept `plugin/` and `managed-settings.json` in the runner's home; on `user` the runner deletes them at its start.

What the plugin relies on of a job (pinned by `jobs/plugin-contract.spec.ts`): `<runner home>/jobs/<job id>/{home,tmp,
clone,sock}`, the socket at `sock/tc.sock`, `TC_API_URL=http://tc/api/v1`, and chat's commands spelled relative to the
clone, the session's working directory.

**Which plugin may use `chat act` (#1553).** The runner allows `chat act --body-file -` only when the plugin the job
runs makes its own end marker (0.16.0 or later). Before the launch it reads `.claude/product-team/MANIFEST.json` from
the commit it copied the plugin from, as a git object of at most 256 KB, and checks that the job's clone holds that
commit's plugin and skill (tree ids, the skill's blob, nothing modified, untracked or ignored there by `git status`),
regular files only. Anything else keeps every other chat command and withholds `chat act` alone: the PM still answers, and its
actions wait until the plugin is updated. The job's events carry one notice: `{chatAct: 'allowed'}`, or `{chatAct:
'withheld', reason}` with `reason` one of `manifest-missing`, `manifest-too-large`, `manifest-invalid`,
`version-not-semver`, `version-below` (a pre-release of 0.16.0 included), `not-regular-files`, `clone-differs`,
`unreadable` (the runner's log names the error). The fix for
each is the same: vendor plugin 0.16.0 or later on the project's default branch. A version number proves nothing
about the code: the check keeps an old plugin from running with a command it was not written for, not a hostile
repository, which can write any number into its manifest.

**When `chat act` is withheld (#1553 slice 3).** The clone's skill must be a regular file too, not only the same object.
For `manifest-missing`, `version-below` and `version-not-semver` the chat status carries `pluginUpdate`, and the
thread tells the owner that updating the team's plugin brings the chat's actions back; the other reasons say nothing
there, as they are not cured by an update.

**Files the owner attached in the chat (#1555).** With plugin 0.19.0 or later, by the same check, a `chat` job may also
run `chat files <message id> [<file id>...]`, which fetches the files of one owner message into the job's
`tmp/tc-files/`, and Read reaches that one folder outside the clone: nothing beside it, and the job has no tool that
writes there. The events carry a second notice: `{chatFiles: 'allowed'}`, or `{chatFiles: 'withheld', reason}` with the
reasons above; an older plugin's turn answers as before, without the files. The folder goes with the job's.

**What a chat turn leaves in the job's log (#1555).** The PM's own words may tell what a file shows and would outlive it, so
they stay out of the job's events and of its summary: the events name the tools used and carry the notices, what the CLI
prints on stderr and how the turn ended. An API error is there by its code and status alone (`{apiError: 'billing_error',
status: 400}`, and `The Claude API refused the request: invalid_request_error (400).` in the summary); any other text on
the CLI's stdout is dropped, its own warnings included. The PM's answer is in the chat.

**Git config allow-list (#645, #694).** Besides planted hooks, the runner refuses a mirror or clone that has an
`objects/info/alternates` file, or whose effective config (read with the job's `HOME` and without the host's own
file, `GIT_CONFIG_NOSYSTEM=1`, so every scope listed is judged, #1613)
holds any key outside what the runner's own git commands write: `core.repositoryformatversion`, `core.bare`,
`core.filemode`, `core.logallrefupdates`, `core.ignorecase`, `core.precomposeunicode`, `core.symlinks`,
`extensions.objectFormat`, `extensions.refStorage`, `remote.origin.{url,fetch,mirror,tagOpt}` and
`branch.<name>.{remote,merge}`, each only with the value git writes (#721): `remote.origin.url` the configured
upstream, `remote.origin.fetch` `+refs/*:refs/*` in the mirror and `+refs/heads/*:refs/remotes/origin/*` in the clone,
`remote.origin` spelled in lower case (git compares that part case-sensitively, so `remote.ORIGIN` is another remote).
Everything else is refused, harmless or not (`user.name`, `http.sslVerify`, `http.proxy`, `core.fsmonitor`,
`sequence.editor`, a second remote, a credential helper, ...). The refusal names the key and its scope, never the
value. The mirror fetch passes its refspec on the command line, and after each fetch the runner points the mirror's
`HEAD` at the branch the upstream advertises as its default (`git ls-remote --symref origin HEAD`, one extra request),
so a rewritten ref or `HEAD` never chooses the commit the plugin is vendored from. An upstream that advertises no
default branch is refused. To recover, remove the key with `git --git-dir <mirror> config --unset <key>` or
delete `work/<project>/mirror` so the runner re-clones it. Do not set options in a mirror's own config: if your
upstream needs a proxy, set `HTTPS_PROXY` in the runner's environment; for TLS, `SSL_CERT_FILE` / `SSL_CERT_DIR`; for
anything else, the runner's global git config (below).

**Git environment (#648).** The mirror fetch sees only these variables of the runner's process: `HOME`, `PATH`, `USER`,
`LOGNAME`, `TMPDIR`, `SSH_AUTH_SOCK`, `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY` (and lower-case forms),
`SSL_CERT_FILE`, `SSL_CERT_DIR`, `CURL_CA_BUNDLE`, and, restored for private upstreams, `XDG_CONFIG_HOME`,
`KRB5CCNAME` and `GNUPGHOME`. The runner's own global git config (`~/.gitconfig` and
`$XDG_CONFIG_HOME/git/config` of the runner's `HOME`) is the operator's file and is **not** judged by the allow-list:
the allow-list reads the config with the job's `HOME`, and the fetch is what uses the runner's. Keep that file and
`XDG_CONFIG_HOME` out of a job's reach: never point `XDG_CONFIG_HOME` at a directory a job can write (a job's `HOME`,
`TMPDIR`, clone or the runner's `work/`), and on the `none` backend, where a job runs as the runner's user, expect that
a job can edit it. Not passed, on
purpose: `SSH_ASKPASS` / `SSH_ASKPASS_REQUIRE` (name a program ssh would run, the same class as `core.askPass`), every
`GIT_*` variable (including `GIT_SSL_*`, `GIT_ASKPASS`, `GIT_SSH_COMMAND`, `GIT_CONFIG_*`), and anything else. For a
private https upstream use the runner's own credential helper; for ssh use an agent (`SSH_AUTH_SOCK`). There is no
operator opt-in to extend the list: a new need is an issue, so each variable gets a review.

## Pause on a usage limit (decision 9, #571)

When the Claude CLI reports a usage or rate limit, the runner finishes that job `failed` with the reason and the reset
time and stops claiming. The pause lasts until the CLI's reset time when the CLI gives one. Otherwise the back-off is
5 → 10 → 20 → 60 minutes, and a successful job resets it. The pause is kept in `TC_RUNNER_HOME/state.json`, so a
restart honours it. It is mirrored to the console. Settings › Runners and the board tile show "paused until …", and the
console's claim skips the runner until that time. The runner posts the pause before it finishes the job, and a limit
failure does not count towards the failure streak only while the console holds that pause (#596): a limit failure
from a runner with no pause on the console counts like any other, and three in a row pause the project. Each left-out
failure is in the audit log as `job.streak-excluded`. A runner older than this change finishes first and pauses
second, so its limit failures count.

The pause lifts by itself. Stage A has no manual resume. Do not delete or edit `state.json`: the runner refuses one
it cannot read, and the console keeps its own copy of the pause until the time it was given. An unknown failure is
never retried. It shows as `failed` with the exit code.

## Claude plan limits («Лимиты Claude», #1326)

On a subscription sign-in the CLI prints a `rate_limit_event` line when a usage window moves (its rounded percentage,
reset, status or threshold). The runner reads from it only numbers and enums — each window's status
(`allowed`, `allowed_warning`, `rejected`), its utilization when the CLI gives one, its reset time and which window is
the limiting one — and sends them to the console on the job's heartbeat when they changed, and once more before the
job finishes if the last change has not reached the console yet. An API-key sign-in prints no such line, so its
runner reports nothing. Nothing else leaves the runner: no credential, header, prompt or output, and the runner never
reads a Claude config file or the private usage endpoint.

- **What you see on the runner.** The first event after the runner starts writes one log line,
  `debug: first rate_limit_event shape: …`, with the member names and JSON types of the CLI's event (never a value):
  the check that the live CLI still sends the shape this release reads. The job's log gets a notice
  `limits: first-reading` (how many windows, whether a percentage came), and `limits: unknown-window` once if the CLI
  sent a window or status this release does not know (dropped, never forwarded).
- **The percentage is optional.** Only the CLI's undocumented `unifiedWindows` block carries the 5-hour and weekly
  percentages; without it the runner reports the limiting window's status and reset alone. Both are normal.
- **The pause gets the exact reset.** When a job ends on a usage-limit message and the CLI reported a `rejected`
  window, the runner pauses until that window's reset instead of guessing from the text (still capped at 24 hours).
- **A refused report never costs the lease.** If the console refuses a report (422, for example a clock more than
  5 minutes ahead), the runner drops that report and beats again without it.
- **Retention.** The console keeps 8 days of readings (at most 3000 per runner) and deletes a runner's readings when
  it is revoked.

## Context watcher (#1320)

A long job fills its session's context. Before the CLI's own compaction summarises its state away, the runner hands
the job over to a fresh session of the same job:

1. The runner reads the context in use from the stream (the newest main-loop request's prompt size). At 80 % of the
   limit the heartbeat says `near-limit`; at the limit the runner waits for the next tool result, when no tool is
   running, and kills the session with the same kill the `maxMinutes` limit uses. A CLI that prints no tool-result
   lines in headless mode is killed instead at its next main-loop message that asks for no tool: by then every earlier
   tool has returned, and the message's own tools have not started.
2. It resumes that session (`claude -p --resume <id>`) for one turn of at most 3 turns with a fixed prompt that asks
   for the state handoff (scope, pull requests, work in flight, queue, rules, owner decisions) ending with the line
   `handoff: complete`. Without that line, or if the turn fails or runs past 10 minutes, the runner writes its own
   short handoff from numbers and tool names instead.
3. The handoff is redacted and written to `handoff.md` in the job's socket directory; the job sees its path as
   `TC_HANDOFF_FILE`. A fresh session starts with the job's prompt plus one fixed line pointing at that file.

Every resume and fresh session gets the same launch flags as the first one (settings, setting sources, MCP config,
disallowed tools, model). The job keeps its lease, token, socket and sandbox; the handoff never leaves the sandbox and
is wiped with it. In-process subagents of the killed session stop with it; the handoff's "Running at handoff" section
is how the fresh session knows to start them again.

`config.json` → `watch` (both optional; the runner refuses other keys or values out of bounds):

| Key | Default | Bounds | Meaning |
| --- | --- | --- | --- |
| `contextTokens` | 300000 | 50000–2000000 | The threshold. A model with a known window caps it at 75 % of that window: 150000 on a 200K model. |
| `maxRestarts` | 3 | 0–5 | Restarts one job may make. At the cap the runner posts a `restart-cap` notice and the session runs on (the CLI compacts). `0` turns restarts off. |

```json
"watch": { "contextTokens": 300000, "maxRestarts": 3 }
```

What the console sees: each heartbeat carries `watch` (state, context tokens, the limit, sessions, restarts,
compactions; numbers and enums only), the job's events carry `notice` rows with a `watch` key (`context` every 50000
tokens, `compaction`, `handoff` with `session` or `fallback` and its size in bytes, `restart`, `restart-cap`,
`restart-unavailable`), and the finish's metrics sum the sessions: `total_cost_usd` is each session's last result
added up (a resumed session's total already holds its earlier spend), `modelUsage` the cost and tokens per model
counted the same way (subagents included; left out when a session gave no split), plus `sessions`, `restarts`, `compactions`
and `contextTokensMax` when the watcher acted.

Only the `user` backend (and `none` in local development) restarts. On `container` the session's transcript does not
survive the container, so the watcher only reports (`restart-unavailable`, reason `backend`) and never kills (owner
decision D6, 2026-12-09); the job runs on as it did before. The same notice with reason `session-id` means the CLI
gave no session id to resume.

## Stall watcher (#1320)

A session can stop without finishing: a console run's step that ends its turn without its `next:` line (often while it
waits for CI), or a session that prints nothing for a long time. The runner nudges it, then asks you:

1. **A turn without its final report line.** Only kinds with a machine-checkable last line are judged; today that is
   `orchestrate` (`next: children|review|owner|done|blocked`). `task`, `review`, `slot-*`, `burn` and the others are
   never judged this way. The runner waits 2 minutes before the first nudge and 5 before the second, then resumes the
   session (`claude -p --resume <id>`, at most 3 turns) with a fixed prompt: write the report now, or check what it
   waited for once and end with the required line.
2. **A silent session.** No stream line for `silentMinutes` (10): a `silent` notice and the heartbeat state `silent`.
   Still silent at `stallMinutes` (20): the runner kills the session with the job's own kill and resumes it at once
   with a fixed prompt saying a command may have been killed, under the role's own turn limit. The CLI cuts off a
   foreground command after 10 minutes and tells the model, so 20 silent minutes are not a legitimate long command. A
   session that already printed its result and waits on background work is not silent.
3. **Escalation.** Once `maxNudges` (2) are spent, the job finishes with its last result as it is, plus
   `metrics.stall = 'escalated'` and `metrics.nudges`. A console run's step then waits `next-missing` as before, and
   Needs you shows the wait with `stall` (how often it was nudged); «Продолжить» goes on. A Run-now orchestrator job
   (`slot-*`, `burn`, `kickoff`) has no run to wait on, so Needs you shows it as a `stalledJob` row for 24 hours, until
   another job takes the project's orchestrator slot (Run now or Start). Both rows are for owners only. A silent
   session killed with no nudge left ends `failed` with the reason `stalled`.

Every nudge uses the same launch flags as the first session, and the prompts are constants that name nothing from the
job. A Stop, a cancel, a lost lease or a shutdown ends the job at once, also during a backoff. The `maxMinutes` limit
still bounds the whole job, nudges and backoffs included.

`config.json` → `watch` (optional; the same block as the context watcher):

| Key | Default | Bounds | Meaning |
| --- | --- | --- | --- |
| `silentMinutes` | 10 | 5–60 | Silence before the `silent` notice. Must be under `stallMinutes`. |
| `stallMinutes` | 20 | 15–120 | Silence before the kill and the nudge. Never under the CLI's own 10-minute command limit. |
| `maxNudges` | 2 | 0–4 | Nudges one job may get. `0` escalates at once. A third or later nudge waits 5 minutes too. |

What the console sees: the heartbeat's `watch` carries `nudges`, `silentForSeconds` and the states `silent`, `nudged`
and `escalated`; the events carry `notice` rows `silent` (`seconds`), `nudge` (`n`, `reason` `no-marker` or `silent`,
`backoffSeconds`) and `escalated` (`reason`, `nudges`); numbers and enums only. `metrics.stall` is `nudged` when a
nudge got the report, `escalated` when the owner is asked; it and `metrics.nudges` are absent when the watcher did
nothing.

On `container` the watcher only reports: a silent session gets its `silent` notice and a `restart-unavailable`
notice at the stall, and is never killed; a turn without its line escalates at once, since it cannot be resumed
(owner decision D6).

## A console with Cloudflare Access in front (#1616)

The runner and its jobs need one path open without a sign-in: `/api/v1/runner/*`. The runner's key and the job's token
guard it; keep every other path behind Access. From 0.3.1 the runner sends a job's project calls there too, as
`/api/v1/runner/jobs/<job>/project/…`. Runner 0.3.0 and earlier send them to `/api/v1/projects/…`, which Access answers
with a redirect, so a chat job ends without a reply.

- **A new runner with an older console** falls back to `/api/v1/projects/…` by itself. With Access in front the runner's
  log then says `the console is too old`: update the console first.
- **A redirected call** reaches the job as 502 `proxy-console-redirected`. If the job's last project call ended so, the
  job fails with `metrics.reason` `console-blocked`, and the chat says what to open.
- **No answer from the console at all** (network, 429, 5xx): the job goes on while heartbeats fail for up to 90 % of its
  lease (about 4.5 minutes), then the runner stops it with `metrics.reason` `console-unreachable`. The console gives a job
  whose lease ran out to another runner, so running on would do the work twice. The runner judges this by the computer's
  clock: setting it forward by a few minutes during a job can stop a healthy job with the same reason. Start the job again.
- **The runner check** on Settings › Runners makes one such call without credentials. If it does not reach the console the
  check fails with `host-not-ready`, and the runner's log names what answered.

## Update (decision 10, RR13)

`config.json` → `update.policy` decides what the runner does about new releases. The default is `notify`.

| Policy | What happens |
| --- | --- |
| `off` | `update` refuses, and the runner never asks. |
| `notify` | The runner does not ask by itself. Settings › Runners shows the console's release and marks a runner below its minimum. You run `update`. |
| `auto` | The runner asks when it starts and, while idle, at most every 6 hours. It installs a verified release and exits, and its service starts the new version. A refusal is logged and the runner keeps the version it has. Auto stays on the installed channel: a runner on a stable release never moves onto a pre-release (`-rc.1`) by itself. Run `update` by hand for that. A runner on a pre-release moves on to a later pre-release or to the stable release. |

`run-once` with `auto` asks too, before it claims. If it installs a release, it stops with `Runner stopped (updated)`
and claims nothing. Run it again to claim with the new version.

`update` and `auto` run `gh` with only `PATH`, `HOME`, `GH_CONFIG_DIR`, `XDG_CONFIG_HOME`, `GH_TOKEN` and
`GITHUB_TOKEN` from the runner's environment. Everything else, `GH_HOST` included, is dropped. A service has no
terminal for `gh auth login`, so log in once as the runner's user (`gh auth login`, stored in that user's
`~/.config/gh`). Or set `GH_TOKEN` in the service's environment to a fine-grained token with no repository access
(public repositories only, read-only). The token reaches `gh` and nothing else: a job is built from an empty
environment and a `*_TOKEN` passthrough is refused (`env-builder.ts`).

`update --check` says whether a release is available. `update` installs it. Both refuse when the policy is `off`. The
console only names a version. `update` decides whether it may install it, against the identity compiled into the
binary (repository `geeera/team-console`, workflow `.github/workflows/release-runner.yml`, ref `refs/tags/v<v>`,
GitHub's OIDC issuer, no self-hosted runner). It delegates the signature and provenance check to `gh attestation
verify`. It refuses when any of these is true, and leaves the install directory untouched:

- `gh` is missing or does not run.
- The console names a lower version than the installed one, or a pre-release of it. A runner is never downgraded.
- The release is below the console's `minimumVersion`.
- The download fails, or `gh attestation verify` fails.
- The tarball holds anything but the release files (an extra file or a symlink), a file does not match the
  `SHA256SUMS` inside the tarball (`node` included), or the new bundle, run by the release's own node, reports another
  version.
- The install directory is not owned by, or not writable only by, the user running `update`.

Then it switches the install directory to the new release in one step. Each release gets its own
`releases/<v>/`, and one `current` symlink names the live one. `team-console-runner.mjs`, `node`, `SHA256SUMS` and each
file in `bin/` (`job-exec`, `team-console-runner`) are symlinks through `current`, so the bundle and the node that runs
it change in the same rename, so the service and the launcher keep the
paths they already use; `bin/` itself stays a real directory, so `bin/job-exec` exists at every step. The switch is one
rename of `current`. A crash leaves the old release or the new one, never a mix of both, and the next `update` removes
what the crash left. A crash during the first conversion leaves a prefix that still runs, with some entries linked and
some not: run `update` again, and it finishes the links even when `current` already names the release. If a `bin.flat`
directory is left next to a missing `bin/` (an earlier layout), the next `update` puts it back and links it.
`update auto` never moves a runner that is not on a pre-release (a stable version, or one that is not SemVer) onto a
pre-release; run `update` by hand for that.
The release that was replaced stays in `releases/` until the next update, and older ones are deleted. The first `update`
of a directory you extracted by hand converts it to this layout. Do not extract a tarball into the directory after
that: use `update`. Restart the service so it runs the new version.

**`container` backend** (install directory owned by the runner's user): run `"$R" update`, then
`systemctl --user restart team-console-runner` or `launchctl kickstart -k gui/$(id -u)/com.team-console.runner`. `gh`
must be logged in as that user. The image is separate. Take the new digest from the release notes, verify it (see
"The container image"), set `container.image` in `config.json` to it, run `docker pull <ref>`, and restart.

**`user` backend** (root-owned install directory): `update` refuses there by design, because `_tcrunner` must not be
able to replace what root installed. `sudo … update` refuses too: root's fixed `PATH` holds no Homebrew `gh`, and the
message points here. Update by hand, as an admin. The console builds these exact commands for the runner: when no
runner of the account is on the minimum, the runner help (#1552) opens with the release, the runner's processor and
the right step 3 for its version, each step one copyable block. The steps below are the same commands:

1. In a fresh folder (`cd "$(mktemp -d)"`), download and verify the new tarball as in "Get a release and verify it".
2. In the same folder, check it again and extract it only if both checks pass, as one `&&` chain, so a failed
   check stops the `sudo tar` (never run `sudo tar` on its own after a step 1 that failed):

   ```sh
   gh attestation verify team-console-runner-<v>-<platform>.tar.gz --repo geeera/team-console \
     --signer-workflow github.com/geeera/team-console/.github/workflows/release-runner.yml \
     --source-ref refs/tags/v<v> --deny-self-hosted-runners \
   && grep ' team-console-runner-<v>-<platform>.tar.gz$' SHA256SUMS | shasum -a 256 -c \
   && sudo tar -xzf team-console-runner-<v>-<platform>.tar.gz --no-same-owner -C /usr/local/lib/team-console-runner \
   && sudo /usr/local/lib/team-console-runner/bin/team-console-runner version
   ```

   The console's step 2 is this chain (with the full `gh attestation verify` flags of step 1).
3. Run `sudo launchctl kickstart -k system/com.team-console.runner`.
4. Run the manual check below again.

### Upgrade notes: check these before you update

- **To the release with #1567: only `chat` jobs start.** Every other kind finishes `failed` with `kind-not-run`
  until a later release gives it a command list. A `chat` job needs Claude Code 2.1.325 or later as the job user finds
  it (`self-check` shows it) and a host whose managed settings are only the runner's: on the `user` backend that is the
  installer's file; on `none`, no managed settings at all, or exactly the runner's file. `env.passthrough` now also
  refuses `PYTHON*`, `*_PROXY`, `SSL_CERT_*`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `GIT_*`,
  `GH_*`, `PT_GITHUB_API`, `PT_REPO`, `PT_NTFY_SERVER` and `PT_NTFY_TOPIC` (the job's tools must not be pointed at
  another endpoint or trust store by the runner's environment); remove them from `config.json`, or every job is refused.
  `PT_TEAM_APP_*` and `PT_REVIEW_APP_*` still pass.

- **To the release that bars `crontab` and `at` for `_tcjob` (#1567): run `install --backend user --yes` after the
  update** (`user` backend). Until then the runner starts no job and `logs/runner.log` names that command. This also
  holds for `update.policy: auto`, which installs the release but does not run `install`.

- **To the release with the runner's push (#1371): the LaunchDaemon's plist changed** (`user` backend). `ExitTimeOut` gives
  a stopped service 180 seconds to end its job and revoke a push token; without it launchd kills the runner sooner, and
  a token in use then lives until its expiry, within the hour. The runner works with the old plist. Before `task` jobs
  are switched on, rewrite and reload it with the four commands of the next note.

- **From a release without node to 0.2.0 or later** (#634 PR 5, `user` backend installed with 0.1.0). The old
  LaunchDaemon names Homebrew's node (`/opt/homebrew/opt/node/bin/node`, or a Cellar path), which the login user can
  replace (S2). After extracting the new release (steps 1–2 of the `user` backend update above), rewrite the plist so it
  runs the release's own node, then reload it:

  ```sh
  R=/usr/local/lib/team-console-runner/bin/team-console-runner
  sudo "$R" install --backend user --dry-run   # lists one step: write …/com.team-console.runner.plist
  sudo "$R" install --backend user --yes
  sudo launchctl bootout system/com.team-console.runner
  sudo launchctl bootstrap system /Library/LaunchDaemons/com.team-console.runner.plist
  ```

  `kickstart` does not reread a changed plist, hence `bootout` then `bootstrap`. Leave a few seconds between them:
  launchd may still be tearing the old job down, and a `bootstrap` too soon answers `Bootstrap failed: 5:
  Input/output error`. Run `bootstrap` again after a pause if it does; the console's version of this step runs
  `install --yes`, `bootout`, `sleep 5` and `bootstrap` as one block and offers `bootstrap` alone to repeat. Then
  `sudo grep 'starting with node' /Users/_tcrunner/logs/runner.log | tail -1` shows
  `/usr/local/lib/team-console-runner/node`, and the runner shows as online on Settings › Runners. `config.json`
  (`toolchain` included) is not touched. The old launcher cannot run as root with Homebrew's node, so run these with the
  new release's launcher, as above.

- **A `config.json` that still has `roles` stops the runner at start** (#685). Every command that loads the config
  (`run`, `run-once`, `update`) exits with `config.json: roles is no longer read: … remove the key`. Each role's model
  now comes from the project's team configuration in the console (Settings › Team). Remove `roles` from
  `config.json` before you update. On `update.policy: auto` the service otherwise restarts the new version every
  30 seconds, and the console only shows the runner going offline: there is no Needs-you item for this one, so check
  the service log (or run `run-once` by hand) after an update if a runner stops reporting in.

- **`credential-source-mismatch`** (#685, ADR 0009 d.3): the project's `access.source` admits only some credential
  kinds (`SOURCE_CREDENTIAL_KINDS` in `apps/runner/src/env/credential.ts`), so a kind that does not match fails every
  job the runner claims for that project, with the reason named in the job's finish:

  | Project's `access.source` | Kind(s) the runner may be enrolled with |
  | --- | --- |
  | `api_key` | `api-key` only |
  | `subscription` | `setup-token`, `claude-config-dir`, or none (falls back to the host's own Claude sign-in) |

  A runner enrolled with `--credential api-key` that serves a `subscription` project is the common case: fix it by
  switching the project's access source to an API key in the console (Settings › Team), or by re-enrolling that
  runner with a subscription credential (`setup-token` or `claude-config-dir`) instead. The message never names the
  credential's value, only its kind and the project's source.

- **0.3.1 checks the way to the console** (#1616). A runner check that passed on 0.3.0 can fail with `host-not-ready` when
  the console's protection turns a job's calls away: see "A console with Cloudflare Access in front".

- **`team-config-invalid`**: the job's claim carried a resolved team configuration (console `team-config/v1` view)
  that the runner's own guard rejects before launch — the view's shape does not match `team-config/v1`, or it names a
  model outside `MODEL_ALLOW_LIST` or a turn limit outside `TEAM_CONFIG_BOUNDS.maxTurns` for the job's role. This
  finishes that one job as failed; it does not stop the runner or other jobs. It points at a console bug or a stale
  runner on an older `team-config/v1` shape than the console now sends: update the runner to the latest release, and
  if it persists, check the project's Settings › Team values are within the console's own bounds and re-save them.
  The refusal never names a value of the view, only that it is out of bounds or not a valid view.

## Revoke a runner

1. In the console, open Settings › Runners and use **Revoke** on the runner. From then on the console refuses its
   JWT, so it can claim nothing and post nothing.
2. On the host, stop the service. Use `sudo launchctl bootout system/com.team-console.runner` on `user`, or
   `systemctl --user disable --now team-console-runner` or
   `launchctl bootout gui/$(id -u)/com.team-console.runner` on `container`.
3. Revoke its Claude credential as the table above says. Delete the runner key from its store ("Where the runner
   key is kept" above: the keychain item on a Mac whose runner user has a keychain, otherwise
   `TC_RUNNER_HOME/keys/runner.key`), its role keys (`role-key:<role>:<home>` items or `keys/role-<role>.key`; the
   console already revoked them with the runner) and `TC_RUNNER_HOME/credentials/`.
4. To enrol the host again, use a new code and an empty `TC_RUNNER_HOME` with no keychain item left for it. The
   runner never overwrites an existing `config.json` or key.

## Manual check on the Mac (L3, plant-then-verify) — `needs:local` (#576)

CI cannot create macOS users, so the owner runs this once after the install and after every runner update. Every
step is expected to pass.

1. `dscl . -read /Users/_tcjob NFSHomeDirectory UserShell` prints `/var/empty` and `/usr/bin/false`.
   `dseditgroup -o checkmember -m _tcjob admin` says *no*.
2. `ls -ld /Users/_tcrunner /Users/_tcrunner/credentials` shows `drwx--x--- _tcrunner _tcjob` and
   `drwx------ _tcrunner`. `sudo -u _tcjob ls /Users/_tcrunner` and `sudo -u _tcjob ls /Users/_tcrunner/credentials`
   are both refused.
   `ls -la /Users/_tcrunner` shows no symlink (#598).
3. `ls -l '/Library/Application Support/ClaudeCode/managed-settings.json'` shows `root wheel` and `-rw-r--r--`.
4. `sudo -l -U _tcrunner` lists exactly one command: `(_tcjob) NOPASSWD: <prefix>/bin/job-exec`.
5. While a job runs, `ls -ld /Users/_tcrunner/jobs/*/sock` shows `drwxr-x--- _tcrunner _tcjob` and the socket is
   `srw-rw----`. A third local user cannot `curl --unix-socket` it.
6. Plant-then-verify: queue the fixture plant job (scenario 3 with the fake CLI as `toolchain.claude`) and then the
   verify job (scenario 4). The second job finishes `clean`. `pgrep -u _tcjob` and
   `pgrep -U _tcjob` print nothing but macOS’s own `distnoted` between jobs. A file
   that the first job left in `/tmp`, `/private/var/tmp`, `/Users/Shared`, `/Library/Caches` or `_tcjob`'s own folder under `/var/folders`
   (`dirname "$(sudo -u _tcjob getconf DARWIN_USER_TEMP_DIR)"`, #600, #1554) is gone, and a
   `notice` with `sweep: removed` is on that job's events. A hard link the first job made in its sandbox to a file
   it does not own (`ln /etc/sudoers jobs/<id>/home/x`) does not stop the cleanup or the next preflight (#601).
   Nor does a file or directory the job locked (#1554). Check that by hand, **before** the first job on a release that
   has it: until then nobody has seen the full sweep as `_tcjob`. Stop the runner first
   (`sudo launchctl bootout system/com.team-console.runner`), then plant as `_tcjob` (a plant from an earlier try must
   be gone first):

   ```bash
   sudo -u _tcjob /bin/sh -c 'set -e; umask 077; mkdir /private/tmp/plant; cd /private/tmp/plant
   mkdir closed mount; touch closed/file flagged denied
   chflags uchg flagged; chmod +a "everyone deny delete" denied; chmod 000 closed
   /sbin/mount_devfs devfs /private/tmp/plant/mount'
   ```

   `sudo -u _tcjob <prefix>/bin/job-exec sweep; echo $?` prints what it deleted, `/private/tmp/plant` among
   it, and then `0`, and the folder `/private/tmp/plant` is gone. Anything else means that something is left: the
   command names it on stderr, and the runner starts no job. The sweep does not count three things: what macOS protects
   from `_tcjob` itself (`com.apple.LaunchServices.dv` under `/var/folders/<..>/0`), a link to another user's file
   that only that user may delete, and `T/com.apple.trustd` there, which macOS made
   undeletable (`ls -ldO` shows `sunlnk`): it stays, emptied. Any other folder with `sunlnk` fails the sweep. Start the runner again (step 3 of "By hand").

   **When the runner refuses because of a leftover.** `logs/runner.log` says "files of _tcjob are left in …" or "could
   not remove the job's files in …" with the job's folder, or "sweep exited 1", and then the first ten names (anything
   but plain characters in a name, and `\` and `|`, is written as `\uXXXX`). The runner then exits, launchd
   starts it again, and each start tries the cleanup again, opening a folder it had closed (#1694). So act only when
   the message keeps coming back. What is left was written by a job, so end the job user's processes before anything
   else, and never paste a name you find there into a command unquoted.

   1. Stop the runner, then `sudo -u _tcjob <prefix>/bin/job-exec reap`. `pgrep -u _tcjob` and `pgrep -U _tcjob` must print nothing, or
      only the pid of macOS's own `distnoted`, which starts again by itself. A name does not show that it is that one;
      `sudo launchctl print user/$(id -u _tcjob)/com.apple.distnoted.xpc.agent` does: the same `pid`, with `path` in
      `/System/Library/LaunchAgents/`. If anything else is printed, stop here: root deletes nothing while a `_tcjob` process runs.
   2. `mount | grep -e _tcrunner -e _tcjob` must show no mount. If it shows one, restart the Mac, which ends it; the
      runner then starts by itself and tries again.
   3. For a job's folder, remove all of it: nothing in it is kept, and its name is only the job's id. Unlock only what
      `_tcjob` owns, never with `-R`: the folder may hold a hard link to a system file, which would lose its own flags
      and ACL. `/Users/_tcrunner` is the default home; put yours there if `TC_RUNNER_HOME` names another.

      ```bash
      sudo find -x /Users/_tcrunner/jobs/<job id> -user _tcjob -exec chflags -h nouchg,noschg {} +
      ```

      ```bash
      sudo find -x /Users/_tcrunner/jobs/<job id> -user _tcjob -exec chmod -h -N {} +
      ```

      ```bash
      sudo rm -rfx /Users/_tcrunner/jobs/<job id>
      ```

   4. For the sweep, `sudo -u _tcjob <prefix>/bin/job-exec sweep` names on stderr what it could not remove. For a folder
      that `ls -ldO` shows with `sunlnk`, first run `sudo chflags -h nosunlnk '<path>'`. Look at it
      with `ls -lab`, then use the same three commands on that one path, in single quotes.
      A name with a quote, or one shown with `\` escapes, cannot be typed safely. Then run the first two commands on the
      swept directory that holds it instead (they touch only what `_tcjob` owns), read the entry's inode number with
      `ls -laib`, and delete it by that number:

      ```bash
      sudo find -x <the swept directory> -inum <number> -user _tcjob -exec rm -rfx {} +
      ```

   5. Start the runner again.

7. Start a background process as `_tcjob` (`sudo -u _tcjob sleep 999 &`) and wait for the next poll. The runner
   kills it before claiming. If the kill fails, the runner refuses to claim and says why in `logs/runner.log`.
8. `ls -l /usr/local/lib/team-console-runner /usr/local/lib/team-console-runner/bin` shows everything owned by `root`
   and writable by no one else, and `…/bin/team-console-runner version` prints the version you installed.
