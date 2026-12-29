import { workspaceRoot } from '@nx/devkit';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

/**
 * #1556 slice 2 (security note M11, "PR text misleads or reaches the commit"): the PR author's words for the owner are
 * shown on the PR page and nowhere else. They are never an input to the gate or the merge, a commit text, a
 * notification, a log line or a model call. This spec pins who touches them: the extraction helpers and the summary
 * route's names appear only in the route, its wiring and the console's display, and the route writes no log or audit
 * row. Jobs never reach the route (its matrix row is `ACCOUNT_READ`, `tracker-matrix.spec.ts`).
 */

const ROUTE = 'apps/api/src/routes/pr-summary.ts';
/** Reads the body without that section, for a review job. */
const REVIEW_INPUT = 'apps/api/src/routes/pr-review-input.ts';
const PLAIN_TEXT = 'libs/shared/plain-text/src';
/** Names that carry the text or make it. */
const NAMES = [
  'markdownSectionOf',
  'boundedPlainText',
  'forTheOwnerOf',
  'FOR_THE_OWNER_HEADING',
  'createPullRequestSummaryRoutes',
  'PullRequestSummaryDto',
  'isPullRequestSummaryDto',
  'pullRequestSummary',
] as const;
/** Every shipped file allowed to name one of them. */
const ALLOWED: readonly string[] = [
  ROUTE,
  REVIEW_INPUT,
  'apps/api/src/app.ts',
  `${PLAIN_TEXT}/index.ts`,
  `${PLAIN_TEXT}/lib/markdown-section.ts`,
  `${PLAIN_TEXT}/lib/bounded-text.ts`,
  'libs/shared/contracts/src/lib/pull-requests.ts',
  'libs/console/entities/gate/src/lib/gate.api.ts',
  'libs/console/entities/gate/src/lib/gate.guards.ts',
  'libs/console/entities/gate/src/lib/owner-summary.ts',
  'libs/console/entities/gate/src/lib/pr-summary.store.ts',
];
/** The gate, the merge judgement and what writes outward: never one of the names. */
const GATE_AND_OUTBOUND: readonly string[] = [
  'libs/worker/gate/src',
  'apps/api/src/gate',
  'apps/api/src/routes/pr-gate.ts',
  'apps/api/src/routes/pr-verdicts.ts',
  'apps/api/src/routes/notifications.ts',
  'apps/api/src/routes/push.ts',
  'apps/api/src/notices',
  'apps/runner/src',
];

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.wrangler', 'coverage']);

function filesUnder(relativeDir: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      if (SKIPPED_DIRS.has(entry)) {
        return [];
      }
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        return walk(full);
      }
      return entry.endsWith('.ts') && !entry.endsWith('.d.ts') ? [relative(workspaceRoot, full)] : [];
    });
  return walk(join(workspaceRoot, relativeDir));
}

const isShipped = (file: string): boolean =>
  !/\.(spec|stories)\.ts$/.test(file) && !file.includes('/testing/') && !file.endsWith('.fixture.ts');
const SOURCES = [...filesUnder('apps'), ...filesUnder('libs')].filter(isShipped);

/** The names of `NAMES` an identifier in `file` spells. */
function namesIn(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(workspaceRoot, file), 'utf8'),
    ts.ScriptTarget.ES2022,
    true,
  );
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && (NAMES as readonly string[]).includes(node.text)) {
      found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found];
}

describe('the PR author’s text for the owner stays on the page (#1556 slice 2)', () => {
  it('finds the route and the helpers, so the scan reads the sources it is meant to', () => {
    expect(SOURCES).toContain(ROUTE);
    expect(namesIn(ROUTE)).toEqual(
      expect.arrayContaining(['markdownSectionOf', 'boundedPlainText', 'forTheOwnerOf']),
    );
  });

  it('is named only by the route, its wiring, the contract and the console’s display', () => {
    const naming = SOURCES.filter((file) => namesIn(file).length > 0);
    expect(naming.filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });

  it('is taken out of what a review job reads (#1567): the route names the cleaning and the heading alone', () => {
    expect(namesIn(REVIEW_INPUT).sort()).toEqual(['FOR_THE_OWNER_HEADING', 'boundedPlainText']);
    expect(readFileSync(join(workspaceRoot, REVIEW_INPUT), 'utf8')).toContain(
      'withoutMarkdownSection(pull.body, FOR_THE_OWNER_HEADING)',
    );
  });

  it.each(GATE_AND_OUTBOUND)('%s never reads it', (dir) => {
    const files = dir.endsWith('.ts') ? [dir] : SOURCES.filter((file) => file.startsWith(`${dir}/`));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect({ file, names: namesIn(file) }).toEqual({ file, names: [] });
    }
  });

  it('writes no log line and no audit row in the route', () => {
    const route = readFileSync(join(workspaceRoot, ROUTE), 'utf8');
    expect(route).not.toMatch(/logger|audit|console\./);
  });
});
