# shellcheck shell=bash
# This instance's identity for the owner-setup scripts (#106): which repository they act on and what the Workers
# (and so the GitHub Apps) are called. Shared by set-secrets.sh and create-apps.sh; sourced, never executed.
# Nothing here has a built-in default: a copy of the console that forgot to set a value must stop, not act on
# the original owner's repository.
#
# Sources, in this order:
#   - the repository: TEAM_CONSOLE_REPO (env) if set, else the `repo:` line of .product-team/project.yml;
#   - the Worker names: `env.<env>.name` of the Worker's wrangler.jsonc, read with the same dependency-free JSONC
#     reader deploy.yml's guards use (tools/deploy-guard/check-d1-placeholder.js).

INSTANCE_PROJECT_YML=".product-team/project.yml"
INSTANCE_JSONC_READER="tools/deploy-guard/check-d1-placeholder.js"

# GitHub's shapes: an owner is 1-39 letters, digits and inner single hyphens; a repository name is letters,
# digits, '.', '_' and '-'. Checked because the value lands in `gh api repos/<repo>` paths and `--repo` flags.
INSTANCE_REPO_RE='^[A-Za-z0-9]([A-Za-z0-9]|-[A-Za-z0-9]){0,38}/[A-Za-z0-9._-]{1,100}$'
INSTANCE_WORKER_RE='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'

# instance_repo
#   Prints `owner/name`. Exits non-zero with an error on stderr when no source gives a well-formed value; call
#   it as `REPO=$(instance_repo) || exit 1`.
instance_repo() {
  local repo="" origin=""
  if [ -n "${TEAM_CONSOLE_REPO:-}" ]; then
    repo="${TEAM_CONSOLE_REPO}"
    origin="TEAM_CONSOLE_REPO"
  elif [ -f "${INSTANCE_PROJECT_YML}" ]; then
    # Top-level `repo: owner/name`, optionally quoted, optionally followed by ` # comment`; anything else is
    # left in place for the shape check below to reject.
    repo=$(sed -nE 's/^repo:[[:space:]]*//p' "${INSTANCE_PROJECT_YML}" | head -n 1 \
      | sed -E "s/[[:space:]]+#.*\$//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/")
    origin="the 'repo:' line of ${INSTANCE_PROJECT_YML}"
  else
    echo "error: no console repository configured — set TEAM_CONSOLE_REPO=<owner>/<name> or 'repo:' in ${INSTANCE_PROJECT_YML} (see .product-team/owner-checklist.md)" >&2
    return 1
  fi

  if [ -z "${repo}" ]; then
    echo "error: ${origin} is missing or empty — set it to this console's repository as <owner>/<name>" >&2
    return 1
  fi
  if ! printf '%s' "${repo}" | grep -qE "${INSTANCE_REPO_RE}" || [ "${repo#*/}" = "." ] || [ "${repo#*/}" = ".." ]; then
    echo "error: ${origin} is '${repo}', which is not a GitHub repository as <owner>/<name>" >&2
    return 1
  fi
  printf '%s' "${repo}"
}

# instance_worker_name CONFIG ENV
#   Prints `env.<ENV>.name` of the wrangler config CONFIG. Exits non-zero with an error when the file does not
#   parse, the block or name is missing, or the name is not a valid Worker name.
instance_worker_name() {
  local config="$1" env="$2" name
  if [ ! -f "${INSTANCE_JSONC_READER}" ]; then
    echo "error: ${INSTANCE_JSONC_READER} not found — run this from the repository root" >&2
    return 1
  fi
  # shellcheck disable=SC2016 # the single-quoted text is JavaScript; its ${...} are template literals.
  if ! name=$(node -e '
      const { parseJsonc } = require(process.argv[1]);
      const fs = require("node:fs");
      let config;
      try { config = parseJsonc(fs.readFileSync(process.argv[2], "utf8")); } catch (error) {
        process.stderr.write(`error: ${process.argv[2]} does not parse: ${error.message}\n`);
        process.exit(2);
      }
      const name = config?.env?.[process.argv[3]]?.name;
      if (typeof name !== "string" || name === "") {
        process.stderr.write(`error: ${process.argv[2]} has no env.${process.argv[3]}.name\n`);
        process.exit(3);
      }
      process.stdout.write(name);
    ' "${PWD}/${INSTANCE_JSONC_READER}" "${config}" "${env}"); then
    return 1
  fi
  if ! printf '%s' "${name}" | grep -qE "${INSTANCE_WORKER_RE}"; then
    echo "error: env.${env}.name in ${config} is '${name}', which is not a Worker name (lowercase letters, digits, inner hyphens)" >&2
    return 1
  fi
  printf '%s' "${name}"
}
