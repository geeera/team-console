#!/usr/bin/env bash
# Stub-based integration test for set-secrets.sh (PR #54 QA round 4): no network, no real gh/wrangler
# account, `gh` and `wrangler` are shell stubs on PATH inside a scratch copy of the repo layout the script
# expects. Exercises the two cases QA reproduced:
#   1. Fresh account: `wrangler secret list` fails with wrangler 4.124's "Worker ... not found" (the Worker
#      does not exist until `wrangler secret put` creates it as a draft) — the script must still succeed and
#      set VAPID_PRIVATE_KEY.
#   2. An unrelated wrangler failure (auth) on the same call — the script must abort, never silently treat it
#      as "not set".
#   3-6 (#106). The repository: project.yml's `repo:` by default, TEAM_CONSOLE_REPO over it, an explicit error
#      when neither is set, and a malformed value rejected — the last two before `gh` is ever called.
# Deliberately not `set -e`: every command's exit code is checked explicitly so one failing assertion does
# not hide the next.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAILURES=0

fail() {
  echo "FAIL: $1" >&2
  FAILURES=$((FAILURES + 1))
}

# A fresh scratch repo with only what set-secrets.sh looks for: the two wrangler configs (used just for their
# existence, contents don't matter here) and a `node_modules/.bin/wrangler` stub.
new_scratch_repo() {
  local dir
  dir=$(mktemp -d)
  mkdir -p "${dir}/repo/apps/api" "${dir}/repo/apps/hooks" "${dir}/repo/node_modules/.bin" "${dir}/repo/tools/owner-setup/lib" "${dir}/bin"
  cp "${SCRIPT_DIR}/set-secrets.sh" "${dir}/repo/tools/owner-setup/set-secrets.sh"
  cp "${SCRIPT_DIR}/vapid-keygen.js" "${dir}/repo/tools/owner-setup/vapid-keygen.js"
  # set-secrets.sh now sources this (#61 REVIEW round 1, shared with create-apps.sh) — no behavior change here.
  cp "${SCRIPT_DIR}/lib/wrangler-secret.sh" "${dir}/repo/tools/owner-setup/lib/wrangler-secret.sh"
  # #106: the repository comes from this instance's project.yml (or TEAM_CONSOLE_REPO), never a literal.
  cp "${SCRIPT_DIR}/lib/instance.sh" "${dir}/repo/tools/owner-setup/lib/instance.sh"
  mkdir -p "${dir}/repo/.product-team"
  printf 'name: Team Console\nrepo: geeera/team-console\n' > "${dir}/repo/.product-team/project.yml"
  : > "${dir}/repo/apps/api/wrangler.jsonc"
  : > "${dir}/repo/apps/hooks/wrangler.jsonc"
  printf '%s' "${dir}"
}

# $1: "not-found" (wrangler 4.124's real wording for a Worker that was never deployed) or "auth" (an
# unrelated failure that must still abort the script).
# Exact wording from wrangler 4.124.0's isWorkerNotFoundError (packages/wrangler/src/secret/index.ts) —
# matches what set-secrets.sh's worker_secret_exists greps for. The backticks below are literal text for the
# generated stub, not command substitution.
# shellcheck disable=SC2016
STUB_NOT_FOUND_ERROR='✘ [ERROR] Worker "team-console-dev" (env: dev) not found.
If this is a new Worker, run `wrangler deploy` first to create it.'

# shellcheck disable=SC2016
STUB_AUTH_ERROR='✘ [ERROR] You are not authenticated. Please run `wrangler login`.'

install_stub_wrangler() {
  local dir="$1" mode="$2" bin="${1}/repo/node_modules/.bin/wrangler" error_text
  if [ "${mode}" = "not-found" ]; then
    error_text="${STUB_NOT_FOUND_ERROR}"
  else
    error_text="${STUB_AUTH_ERROR}"
  fi
  cat > "${bin}" <<STUB
#!/bin/bash
if [ "\$1 \$2" = "secret list" ]; then
  echo '${error_text}' >&2
  exit 1
fi
if [ "\$1 \$2" = "secret put" ]; then cat >/dev/null; exit 0; fi
exit 0
STUB
  chmod +x "${bin}"
}

install_stub_gh() {
  local dir="$1" bin="${1}/bin/gh"
  cat > "${bin}" <<'STUB'
#!/bin/bash
# Every call's arguments, so the #106 scenarios can tell which repository the script acted on.
printf '%s\n' "$*" >> "${GH_CALL_LOG:?GH_CALL_LOG not set}"
case "$1 $2" in
  "secret list") exit 0 ;;
  "secret set") cat >/dev/null; exit 0 ;;
esac
exit 0
STUB
  chmod +x "${bin}"
}

run_set_secrets() {
  local dir="$1"
  (
    cd "${dir}/repo" || exit 127
    # `VAR=val cmd1 | cmd2` only scopes VAR to cmd1 — it silently did NOT reach `bash set-secrets.sh` here in
    # an earlier version of this test, which then resolved the real system `gh` and, on one run before this
    # was caught, called the real `gh secret set` against the real repository (incident recorded on PR #54).
    # `export` inside this already-isolated subshell, plus an isolated `HOME`/`GH_CONFIG_DIR` with no stored
    # credentials as defense in depth (a `gh` binary found by mistake would then fail closed, not succeed
    # against a real account), plus a hard assertion that `gh`/`wrangler` resolve to the stubs before the
    # script under test ever runs.
    export PATH="${dir}/bin:${dir}/repo/node_modules/.bin:${PATH}"
    export HOME="${dir}/home"
    export GH_CONFIG_DIR="${dir}/home/gh-config"
    mkdir -p "${HOME}" "${GH_CONFIG_DIR}"

    # Scrub anything that could authenticate as the owner if a stub is ever bypassed some other way: gh's own
    # token env vars, and every PT_* variable this plugin's tooling uses for credentials/webhooks/routines.
    unset GH_TOKEN GITHUB_TOKEN
    # shellcheck disable=SC2046 # word-splitting is the point: `compgen -v PT_` lists variable *names*.
    unset $(compgen -v PT_ || true)

    # $2 (#106): TEAM_CONSOLE_REPO for this run; otherwise one from the caller's shell must not leak in.
    unset TEAM_CONSOLE_REPO
    if [ -n "${2:-}" ]; then
      export TEAM_CONSOLE_REPO="$2"
    fi
    export GH_CALL_LOG="${dir}/gh-calls.log"

    resolved_gh=$(command -v gh)
    if [ "${resolved_gh}" != "${dir}/bin/gh" ]; then
      echo "TEST HARNESS BUG: 'gh' resolved to '${resolved_gh}', not the stub at '${dir}/bin/gh' — refusing to run set-secrets.sh, which would otherwise touch a real account" >&2
      exit 126
    fi

    resolved_wrangler=$(command -v wrangler || true)
    if [ -n "${resolved_wrangler}" ] && [ "${resolved_wrangler}" != "${dir}/repo/node_modules/.bin/wrangler" ]; then
      echo "TEST HARNESS BUG: a 'wrangler' other than the stub is reachable on PATH ('${resolved_wrangler}') — set-secrets.sh itself only ever calls the pinned node_modules/.bin/wrangler by relative path, but refusing to run in case that ever changes" >&2
      exit 126
    fi

    printf 'stub-cloudflare-token\nstub-account-id\n' | bash tools/owner-setup/set-secrets.sh
  ) 2>&1
}

echo "=== scenario 1: fresh account (Worker not found on the first secret list) ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" not-found
install_stub_gh "${dir}"
output=$(run_set_secrets "${dir}")
rc=$?
rm -rf "${dir}"

if [ "${rc}" -ne 0 ]; then
  fail "expected set-secrets.sh to succeed on a fresh account, exited ${rc}"
  printf '%s\n' "${output}"
elif ! printf '%s' "${output}" | grep -q 'set: VAPID_PRIVATE_KEY -> api Worker'; then
  fail "expected VAPID_PRIVATE_KEY to be set on 'api' despite the fresh-account 'not found' error"
  printf '%s\n' "${output}"
elif ! printf '%s' "${output}" | grep -q 'set: VAPID_PRIVATE_KEY -> hooks Worker'; then
  fail "expected VAPID_PRIVATE_KEY to be set on 'hooks' despite the fresh-account 'not found' error"
  printf '%s\n' "${output}"
else
  echo "ok: a fresh account still gets VAPID_PRIVATE_KEY on both Workers"
fi

echo
echo "=== scenario 2: unrelated wrangler failure (auth) must abort, never be treated as 'not set' ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" auth
install_stub_gh "${dir}"
output=$(run_set_secrets "${dir}")
rc=$?
rm -rf "${dir}"

if [ "${rc}" -eq 0 ]; then
  fail "expected set-secrets.sh to abort on an unrelated wrangler failure, it exited 0"
  printf '%s\n' "${output}"
elif printf '%s' "${output}" | grep -q 'set: VAPID_PRIVATE_KEY'; then
  fail "an unrelated wrangler failure was treated as 'not set' — VAPID_PRIVATE_KEY was set anyway"
  printf '%s\n' "${output}"
elif ! printf '%s' "${output}" | grep -q 'cannot tell whether'; then
  fail "expected the 'cannot tell whether ... is already set' abort message"
  printf '%s\n' "${output}"
else
  echo "ok: an unrelated wrangler failure aborts the script"
fi

# #106 scenarios: which repository the script acts on. $1: scenario dir; prints the distinct `--repo` values gh got.
repos_used() {
  grep -oE -- '--repo [^ ]+' "${1}/gh-calls.log" 2>/dev/null | sort -u | sed 's/^--repo //'
}

echo
echo "=== scenario 3: the repository comes from project.yml's 'repo:' ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" not-found
install_stub_gh "${dir}"
output=$(run_set_secrets "${dir}")
rc=$?
used=$(repos_used "${dir}")
rm -rf "${dir}"

if [ "${rc}" -ne 0 ]; then
  fail "expected set-secrets.sh to succeed with project.yml's repository, exited ${rc}"
  printf '%s\n' "${output}"
elif [ "${used}" != "geeera/team-console" ]; then
  fail "expected every gh call to use project.yml's geeera/team-console, got: ${used:-<none>}"
else
  echo "ok: project.yml's repository is the one gh is called with"
fi

echo
echo "=== scenario 4: TEAM_CONSOLE_REPO wins over project.yml ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" not-found
install_stub_gh "${dir}"
output=$(run_set_secrets "${dir}" "acme-labs/console")
rc=$?
used=$(repos_used "${dir}")
rm -rf "${dir}"

if [ "${rc}" -ne 0 ]; then
  fail "expected set-secrets.sh to succeed with TEAM_CONSOLE_REPO set, exited ${rc}"
  printf '%s\n' "${output}"
elif [ "${used}" != "acme-labs/console" ]; then
  fail "expected every gh call to use TEAM_CONSOLE_REPO's acme-labs/console, got: ${used:-<none>}"
else
  echo "ok: TEAM_CONSOLE_REPO overrides project.yml"
fi

echo
echo "=== scenario 5: no repository configured stops the script before any secret is written ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" not-found
install_stub_gh "${dir}"
rm -f "${dir}/repo/.product-team/project.yml"
output=$(run_set_secrets "${dir}")
rc=$?
calls=$(cat "${dir}/gh-calls.log" 2>/dev/null || true)
rm -rf "${dir}"

if [ "${rc}" -eq 0 ]; then
  fail "expected set-secrets.sh to fail without a configured repository, it exited 0"
  printf '%s\n' "${output}"
elif ! printf '%s' "${output}" | grep -q 'no console repository configured'; then
  fail "expected the 'no console repository configured' error"
  printf '%s\n' "${output}"
elif [ -n "${calls}" ]; then
  fail "gh was called although no repository is configured: ${calls}"
else
  echo "ok: a missing repository is an explicit error, never a default"
fi

echo
echo "=== scenario 6: a malformed repository is rejected ==="
dir=$(new_scratch_repo)
install_stub_wrangler "${dir}" not-found
install_stub_gh "${dir}"
output=$(run_set_secrets "${dir}" "https://github.com/acme-labs/console")
rc=$?
calls=$(cat "${dir}/gh-calls.log" 2>/dev/null || true)
rm -rf "${dir}"

if [ "${rc}" -eq 0 ]; then
  fail "expected set-secrets.sh to reject a URL as the repository, it exited 0"
  printf '%s\n' "${output}"
elif ! printf '%s' "${output}" | grep -q 'not a GitHub repository as <owner>/<name>'; then
  fail "expected the 'not a GitHub repository' error"
  printf '%s\n' "${output}"
elif [ -n "${calls}" ]; then
  fail "gh was called with a malformed repository: ${calls}"
else
  echo "ok: a malformed repository is rejected before gh is called"
fi

echo
if [ "${FAILURES}" -eq 0 ]; then
  echo "ok: set-secrets.sh stub scenarios passed"
  exit 0
else
  echo "${FAILURES} scenario(s) failed"
  exit 1
fi
