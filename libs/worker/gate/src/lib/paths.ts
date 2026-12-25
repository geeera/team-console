import { GateConfigError } from './errors';
import { PY_END as END, pyRepr, pyStrip } from './python-text';
import { coded, type SecurityReason } from './reasons';

// The three tables of the plugin's `ptlib/review.py`, kept textually close to the Python so a diff of the two reads
// line by line. `END` is Python's `$` (it also matches before a final newline); the golden fixtures pin both.

// Paths whose change makes a security review mandatory. Broad on purpose: a false positive costs one review,
// a false negative ships an unreviewed auth or payment change.
export const SENSITIVE = new RegExp(
  '(^|[/_.-])(auth(?![a-z])|oauth|sso|login|session|token(?!s[./])|jwt|password|passwd|credential|secret|' +
    'crypto|encrypt|permission|rbac|acl|roles?(?![a-z])|guard|policy|policies|middleware|cors|csp(?![a-z])|' +
    'security|payment|purchase|billing|checkout|refund|invoice|subscription|wallet|upload|webhook|' +
    'account|user[-_]?data|pii|gdpr|deletion|migrations?(?![a-z])|drizzle|prisma)' +
    `|(^|/)(admin|backoffice)/(?!.*\\.(png|svg|ico|jpe?g|webp|css|scss)${END})` +
    `|\\.controller\\.[jt]s${END}|\\.rules${END}|(^|/)\\.env(\\.|${END})|(^|/)\\.gitleaks(ignore|\\.toml)${END}` +
    `|\\.sql${END}`,
  'i',
);

// Files that steer the agents or the gate itself: a change here is a change to who may merge what.
export const AGENT_TOOLING = new RegExp(
  `(^|/)\\.claude/|^\\.product-team/project\\.ya?ml${END}|(^|/)\\.mcp\\.json${END}|` +
    `(^|/)(CLAUDE(\\.local)?|AGENTS)\\.md${END}|(^|/)CODEOWNERS${END}`,
  'i',
);

export const DEPENDENCY_FILES = new RegExp(
  '(^|/)(package\\.json|pnpm-lock\\.yaml|package-lock\\.json|yarn\\.lock|bun\\.lockb?|requirements[^/]*\\.txt|' +
    'pyproject\\.toml|uv\\.lock|poetry\\.lock|Pipfile(\\.lock)?|go\\.mod|go\\.sum|Cargo\\.toml|Cargo\\.lock|' +
    'Gemfile(\\.lock)?|pubspec\\.yaml|pubspec\\.lock|Podfile(\\.lock)?|build\\.gradle(\\.kts)?|' +
    `settings\\.gradle(\\.kts)?|gradle\\.properties|Dockerfile[^/]*|docker-compose[^/]*\\.ya?ml)${END}` +
    '|(^|/)\\.github/(workflows|actions)/',
  'i',
);

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\/-]/g;

/**
 * A path glob as a regex over the whole repo-relative path: `**` crosses directories, `*` and `?` do not, a
 * trailing `/` means everything below, and a pattern without `/` matches the file name in any directory.
 * Case-insensitive. Throws for syntax it does not support (`{a,b}`, `[abc]`, `!negation`): read literally it
 * would match nothing and drop a required review.
 */
export function globRegex(raw: string, what = 'review.code_paths'): RegExp {
  let pattern = pyStrip(raw);
  while (pattern.startsWith('./')) {
    pattern = pattern.slice(2);
  }
  if (pattern.startsWith('!') || pattern.includes('{') || pattern.includes('[')) {
    throw new GateConfigError(
      `${what}: ${pyRepr(pattern)} is not supported; use plain globs with *, ** and ? ` +
        '(one pattern per alternative, no negation)',
    );
  }
  pattern = pattern.replace(/^\/+/, '');
  if (!pattern) {
    throw new GateConfigError(`${what} has an empty pattern`);
  }
  if (pattern.endsWith('/')) {
    pattern += '**';
  }
  if (!pattern.includes('/')) {
    pattern = `**/${pattern}`;
  }
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 3;
    } else if (pattern.startsWith('**', i)) {
      out += '.*';
      i += 2;
    } else if (pattern[i] === '*') {
      out += '[^/]*';
      i += 1;
    } else if (pattern[i] === '?') {
      out += '[^/]';
      i += 1;
    } else {
      out += (pattern[i] ?? '').replace(REGEX_SPECIAL, '\\$&');
      i += 1;
    }
  }
  return new RegExp(`^(?:${out})$`, 'is');
}

/** The changed paths that count as app or library code under `review.code_paths`. */
export function codeChanges(paths: readonly string[], codePaths: readonly string[]): string[] {
  const patterns = codePaths.filter((p) => pyStrip(p) !== '').map((p) => globRegex(p));
  return paths.filter((path) => patterns.some((rx) => rx.test(path)));
}

/**
 * Why a PR needs SECURITY. `securityPaths` are the project's own globs (`security_paths:` in project.yml on the
 * base branch): they only add to the built-in rules, never remove one.
 */
export function securityReasons(
  paths: readonly string[],
  labels: readonly string[] = [],
  securityPaths: readonly string[] = [],
): string[] {
  return codedSecurityReasons(paths, labels, securityPaths).map((reason) => reason.text);
}

/** `securityReasons` with each reason's code (#1556), in the same order and words. */
export function codedSecurityReasons(
  paths: readonly string[],
  labels: readonly string[] = [],
  securityPaths: readonly string[] = [],
): SecurityReason[] {
  const projectPaths = securityPaths
    .filter((p) => pyStrip(p) !== '')
    .map((p) => [p, globRegex(p, 'security_paths')] as const);
  const reasons: SecurityReason[] = [];
  if (labels.includes('security')) {
    reasons.push(coded('security-label', 'issue labelled security'));
  }
  for (const path of paths) {
    if (AGENT_TOOLING.test(path)) {
      reasons.push(coded('agent-tooling', `agent tooling or gate config: ${path}`));
    } else if (SENSITIVE.test(path)) {
      reasons.push(coded('sensitive-path', `sensitive path: ${path}`));
    } else if (DEPENDENCY_FILES.test(path)) {
      reasons.push(coded('dependencies-or-ci', `dependencies or CI: ${path}`));
    } else {
      const glob = projectPaths.find(([, rx]) => rx.test(path));
      if (glob !== undefined) {
        reasons.push(coded('project-security-path', `project security path (${glob[0]}): ${path}`));
      }
    }
  }
  return reasons;
}
