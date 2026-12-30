import { workspaceRoot } from '@nx/devkit';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #1559, "Stop everything": every statement that hands out a job (claims it, or marks it dispatched) or starts a run's
 * step judges `accountNotStoppedSql` itself, so a stop holds them all. A new one fails here until it does. What the
 * term answers is `libs/worker/db/src/lib/accounts/account-stops.repo.spec.ts`.
 */

const TERM = 'accountNotStoppedSql(';
const DB = 'libs/worker/db/src/lib';

const read = (path: string): string => readFileSync(join(workspaceRoot, path), 'utf8');

const sources = [DB, 'apps/api/src', 'apps/hooks/src', 'libs/worker/orchestration/src']
  .flatMap((root) =>
    readdirSync(join(workspaceRoot, root), { recursive: true, encoding: 'utf8' }).map(
      (file) => `${root}/${file}`,
    ),
  )
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts') && !file.includes('/testing/'));

/** The class methods and functions of a source, by the line that opens them, each up to the next one. */
function membersOf(source: string): string[] {
  return source.split(
    /^(?= {2}(?:private )?(?:async )?\w+\([\s\S]{0,400}?\{$|export (?:async )?function )/mu,
  );
}

/** Members of the whole code base whose text matches `write`, as `file: first line`. */
function writersOf(write: RegExp): { readonly where: string; readonly text: string }[] {
  return sources.flatMap((file) =>
    membersOf(read(file))
      .filter((text) => write.test(text))
      .map((text) => ({ where: `${file}: ${text.trim().split('\n')[0] ?? ''}`, text })),
  );
}

/** The term itself, or one of the constants and helpers below, each of which must hold it. */
const HOLDS_TERM = /accountNotStoppedSql\(|dispatchAdmittedSql\(|RUN_HOLDS_UNDER_CAP|RUN_HOLDS\b/u;

describe('every statement that hands out work holds the account stop term (#1559)', () => {
  it('the helpers the writers use hold it', () => {
    const jobs = read(`${DB}/jobs/jobs.repo.ts`);
    const orchestration = read(`${DB}/jobs/orchestration.repo.ts`);
    const body = (source: string, start: string): string =>
      source.slice(source.indexOf(start), source.indexOf(';\n', source.indexOf(start)));
    expect(body(jobs, 'function dispatchAdmittedSql(')).toContain(TERM);
    expect(body(orchestration, 'const RUN_HOLDS =')).toContain(TERM);
    expect(body(orchestration, 'const RUN_HOLDS_UNDER_CAP =')).toContain(TERM);
  });

  it('a push token is neither asked for nor handed out under a stop (#1371)', () => {
    const tokens = read(`${DB}/jobs/job-push-tokens.repo.ts`);
    const admitted = tokens.slice(tokens.indexOf('const ADMITTED_SQL ='));
    expect(admitted.slice(0, admitted.indexOf(';\n'))).toContain(TERM);
    const [insert] = writersOf(/INSERT INTO job_push_tokens/u);
    expect(insert?.text).toContain('${ADMITTED_SQL}');
    const [issue] = writersOf(/UPDATE job_push_tokens SET status = 'issued'/u);
    expect(issue?.text).toContain(TERM);
  });

  it('a read token is neither asked for nor handed out under a stop (#1695)', () => {
    const tokens = read(`${DB}/jobs/job-read-tokens.repo.ts`);
    const admitted = tokens.slice(tokens.indexOf('const ADMITTED_SQL ='));
    expect(admitted.slice(0, admitted.indexOf(';\n'))).toContain(TERM);
    const [insert] = writersOf(/INSERT INTO job_read_tokens/u);
    expect(insert?.text).toContain('${ADMITTED_SQL}');
    const [issue] = writersOf(/UPDATE job_read_tokens SET status = 'issued'/u);
    expect(issue?.text).toContain(TERM);
  });

  it.each([
    ['claims a job', /UPDATE jobs SET state = 'claimed'/u, 2],
    ['marks a job dispatched', /UPDATE jobs SET[^`]*dispatched_at = \?/u, 1],
    ['takes a run’s lock', /SET orchestrate_run_id = excluded\.orchestrate_run_id/u, 1],
    ['inserts a run’s step', /jobInsertStatement\([^)]*(?:firstStep|step)\b/u, 2],
    ['looks for stalled runs', /orchestrate_run_id IS NOT NULL AND t\.paused_at IS NULL/u, 1],
  ] as const)('a statement that %s', (_name, write, known) => {
    const writers = writersOf(write);
    expect(writers.length, 'the pattern no longer finds the known writers').toBeGreaterThanOrEqual(known);
    const without = writers.filter((writer) => !HOLDS_TERM.test(writer.text)).map((writer) => writer.where);
    expect(without, `add accountNotStoppedSql to: ${without.join(' | ')}`).toEqual([]);
  });
});
