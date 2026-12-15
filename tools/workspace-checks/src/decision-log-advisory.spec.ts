import { workspaceRoot } from '@nx/devkit';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

/**
 * #1327 (architect note §7, AC5): the decision log is history, never authority. An imported entry (`via: 'import'`)
 * — or any entry — is read by nothing that admits, approves, gates, wakes or budgets: it only lists. This spec pins
 * who touches the log: SQL naming `decision_log` or `imports` lives in their repositories alone, those repositories
 * are used only by the writers (the console's own answer, the webhook capture, the tracker decision, the Cron's
 * backfills and import) and by the read and import routes, and every authorisation path names neither.
 */

const API_SRC = 'apps/api/src';
const HOOKS_SRC = 'apps/hooks/src';
const DB_SRC = 'libs/worker/db/src';
const LOG_REPO = `${DB_SRC}/lib/decision-log/decision-log.repo.ts`;
const IMPORTS_REPO = `${DB_SRC}/lib/decision-log/imports.repo.ts`;
const REPO_NAMES = new Set(['DecisionLogRepo', 'DecisionImportsRepo']);
const TABLES = ['decision_log', 'imports'] as const;

/** Every file that may use the log's repositories: writers, the Cron, and the routes that only show the log. */
const REPO_CALLERS: readonly string[] = [
  `${API_SRC}/decision-log/import.ts`,
  `${API_SRC}/decision-log/log-owner-answer.ts`,
  `${API_SRC}/decision-log/sweep.ts`,
  `${API_SRC}/routes/decision-log-import.ts`,
  `${API_SRC}/routes/decision-log.ts`,
  `${API_SRC}/routes/tracker/decisions.ts`,
  `${HOOKS_SRC}/routes/decision-log-capture.ts`,
];

/** Where the console decides who may do what, what runs, what merges and what wakes. */
const AUTHORISATION_PATH: readonly string[] = [
  `${API_SRC}/routes/answer.ts`,
  `${API_SRC}/routes/batch-answer.ts`,
  `${API_SRC}/routes/jobs.ts`,
  `${API_SRC}/routes/runner-jobs.ts`,
  `${API_SRC}/routes/pr-gate.ts`,
  `${API_SRC}/routes/pr-verdicts.ts`,
  `${API_SRC}/routes/orchestration.ts`,
  `${API_SRC}/routes/orchestration-run.ts`,
  `${API_SRC}/actions/dispatch.ts`,
  `${API_SRC}/actions/sweep.ts`,
  `${API_SRC}/projects/lookup.ts`,
  `${DB_SRC}/lib/jobs/jobs.repo.ts`,
  `${DB_SRC}/lib/jobs/team-state.repo.ts`,
  `${DB_SRC}/lib/jobs/orchestration.repo.ts`,
  `${DB_SRC}/lib/team-config/claim-admission.ts`,
  `${DB_SRC}/lib/team-config/access-source.ts`,
  `${HOOKS_SRC}/routes/owner-comment-wake.ts`,
];

const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.wrangler', 'coverage']);

function filesUnder(relativeDir: string, extension: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      if (SKIPPED_DIRS.has(entry)) {
        return [];
      }
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        return walk(full);
      }
      return entry.endsWith(extension) && !entry.endsWith('.d.ts') ? [relative(workspaceRoot, full)] : [];
    });
  return walk(join(workspaceRoot, relativeDir));
}

const isShipped = (file: string): boolean =>
  !/\.(spec|e2e)\.ts$/.test(file) && !file.includes('/testing/') && !file.startsWith('apps/console-e2e/');
const SOURCES = [...filesUnder('apps', '.ts'), ...filesUnder('libs', '.ts')].filter(isShipped);
const AUTH_FILES = filesUnder(`${API_SRC}/auth`, '.ts').filter(isShipped);

interface References {
  /** A string or template literal names one of the tables as a SQL word: never a comment. */
  readonly table: boolean;
  /** An identifier names one of the repositories (an import, a `new`, a type). */
  readonly repo: boolean;
}

const TABLE_WORD = new RegExp(`\\b(?:${TABLES.join('|')})\\b`, 'u');
/** SQL that names a table: `FROM`, `JOIN`, `INTO`, `UPDATE` before it. */
const SQL_USE = new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)\\s+(?:${TABLES.join('|')})\\b`, 'iu');

const cache = new Map<string, References>();

function referencesOf(file: string): References {
  const cached = cache.get(file);
  if (cached !== undefined) {
    return cached;
  }
  const source = ts.createSourceFile(
    file,
    readFileSync(join(workspaceRoot, file), 'utf8'),
    ts.ScriptTarget.ES2022,
    true,
  );
  let table = false;
  let repo = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      table ||= TABLE_WORD.test(node.text) && SQL_USE.test(node.text);
    }
    if (ts.isIdentifier(node) && REPO_NAMES.has(node.text)) {
      repo = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const references = { table, repo };
  cache.set(file, references);
  return references;
}

describe('the decision log authorises nothing (#1327 AC5)', () => {
  it('finds the repositories and their callers, so the scan reads the sources it is meant to', () => {
    expect(SOURCES).toContain(LOG_REPO);
    expect(SOURCES).toContain(IMPORTS_REPO);
    expect(referencesOf(LOG_REPO).table).toBe(true);
    expect(referencesOf(IMPORTS_REPO).table).toBe(true);
    for (const caller of REPO_CALLERS) {
      expect(SOURCES).toContain(caller);
    }
    expect(AUTH_FILES.length).toBeGreaterThan(10);
  });

  it('keeps every SQL statement on decision_log and imports in their repositories', () => {
    expect(SOURCES.filter((file) => referencesOf(file).table).sort()).toEqual(
      [IMPORTS_REPO, LOG_REPO].sort(),
    );
  });

  it('lets only the writers, the Cron and the log’s own routes use those repositories', () => {
    const users = SOURCES.filter(
      (file) =>
        file !== LOG_REPO &&
        file !== IMPORTS_REPO &&
        file !== `${DB_SRC}/index.ts` &&
        referencesOf(file).repo,
    );
    expect(users.sort()).toEqual([...REPO_CALLERS].sort());
  });

  it.each([...AUTHORISATION_PATH, ...AUTH_FILES])('%s never reads the decision log', (file) => {
    expect(SOURCES).toContain(file);
    expect(referencesOf(file)).toEqual({ table: false, repo: false });
  });
});
