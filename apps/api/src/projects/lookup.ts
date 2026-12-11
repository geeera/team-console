import { problem, type WorkerContext } from '@worker/core';
import { ProjectsRepo, RunnersRepo, type ProjectRow, type TrackerProject } from '@worker/db';
import { InvalidRepoNameError, parseRepoName, type RepoName } from '@worker/github';
import { isOwnerIdentity, ownerOnlyRefusal } from '../auth/owner-only.middleware';
import { admits, roleIn, scopeOf, type Scope } from '../auth/scope';
import type { ApiEnv } from '../env';

// Threat row 2 of #9: a slug with `/`, `..` or an encoded slash never reaches D1 or GitHub. Looser than the
// registry's slug rule on purpose: lookups only need to be safe, and a stricter rule lives on write.
const SLUG_PATTERN = /^[a-z0-9-]{1,40}$/;

/**
 * The active project behind `:slug` **inside the request's scope** (ADR 0008 decision 2, the one chokepoint for a
 * slug): archived, unknown and out-of-scope slugs are all `null`, so the 404 `project-not-found` they get is one
 * answer — nothing behind a slug is enumerable across accounts. The scope comes from the identity alone
 * (`scopeOf`), never from a body or a query.
 */
export async function findProject(c: WorkerContext<ApiEnv>, slug: string): Promise<ProjectRow | null> {
  if (!SLUG_PATTERN.test(slug)) {
    return null;
  }
  const row = await new ProjectsRepo(c.env.DB).findActiveBySlug(slug);
  if (row === null) {
    return null;
  }
  const scope = scopeOf(c.get('identity'), c.env);
  const inScope =
    scope.kind === 'runner'
      ? row.account_id === scope.accountId && (await runnerServedSlugsOf(c, scope)).has(row.slug)
      : admits(scope, row);
  if (!inScope) {
    c.get('logger').warn('project refused', { reason: 'out-of-scope', identity: c.get('identity').kind });
    return null;
  }
  return row;
}

/**
 * The slugs a runner scope serves, as the claim's own term answers them (`servedProjectsOf`: `runnerServesSql` on the
 * stored row, D3 applied, inside the runner's account) — one definition for `selected` and `all` alike (#794).
 */
async function runnerServedSlugsOf(
  c: WorkerContext<ApiEnv>,
  scope: Extract<Scope, { readonly kind: 'runner' }>,
): Promise<ReadonlySet<string>> {
  const served = await new RunnersRepo(c.env.DB).servedProjectsOf(scope.accountId, scope.runnerId);
  return new Set(served.map((row) => row.slug));
}

/** The scope's active projects (`/needs-you`, `/overview`, the registry list): an empty scope lists nothing. */
export async function scopedProjectsOf(
  c: WorkerContext<ApiEnv>,
  include: 'active' | 'all' = 'active',
): Promise<ProjectRow[]> {
  const scope = scopeOf(c.get('identity'), c.env);
  const repo = new ProjectsRepo(c.env.DB);
  switch (scope.kind) {
    case 'accounts':
      return include === 'all' ? repo.listAll(scope.accountIds) : repo.listActive(scope.accountIds);
    case 'project': {
      // A job lists its own project only (R4), and never an archived one.
      const row = await findProject(c, scope.slug);
      return row === null ? [] : [row];
    }
    case 'runner': {
      // A runner lists the projects of its own account its scope serves (ADR 0008 decision 2, #775); a slug of
      // another account is not its, whatever `allowed_projects` says.
      const rows = await repo.listActive([scope.accountId]);
      const served = await runnerServedSlugsOf(c, scope);
      return rows.filter((row) => served.has(row.slug));
    }
    case 'none':
      return [];
  }
}

/** The account ids a request may create or list in; `[]` for an identity with no account scope. */
export function scopedAccountIdsOf(c: WorkerContext<ApiEnv>): readonly string[] {
  const scope = scopeOf(c.get('identity'), c.env);
  return scope.kind === 'accounts' ? scope.accountIds : [];
}

/** The tracker view of a scoped row (one read serves the registry and the tracker). */
export function trackerProjectOf(row: ProjectRow): TrackerProject {
  return {
    slug: row.slug,
    accountId: row.account_id,
    tracker: row.tracker,
    keyPrefix: row.key_prefix,
    nextItemNumber: row.next_item_number,
    cutoverAt: row.cutover_at,
  };
}

/**
 * Whether the identity may make the project's owner-grade writes (#482 security review: registry edits, answers,
 * team and sprint commands, snooze) — the account owner's, not any member's, and not the Access owner's on an
 * account it is merely a member of. The dev/stage service identity always may. No logging: this is also read at
 * display time (`needs-you`'s `canManage`, #735), where a `false` is not a refused write.
 */
export function canManageProject(c: WorkerContext<ApiEnv>, project: ProjectRow): boolean {
  return ownsAccount(c, project.account_id);
}

/** `canManageProject` for an account: its owner, or the dev/stage service identity. */
export function ownsAccount(c: WorkerContext<ApiEnv>, accountId: string): boolean {
  const identity = c.get('identity');
  return identity.kind === 'service' || roleIn(identity, c.env, accountId) === 'owner';
}

/**
 * 403 `account-owner-only` unless `canManageProject` allows it. Called after `findProject`, so it never reveals a
 * slug.
 */
export function projectOwnerRefusal(c: WorkerContext<ApiEnv>, project: ProjectRow): Response | null {
  if (canManageProject(c, project)) {
    return null;
  }
  c.get('logger').warn('project write refused', {
    reason: 'account-owner-only',
    identity: c.get('identity').kind,
  });
  return problem(c, {
    type: 'account-owner-only',
    title: 'Forbidden',
    status: 403,
    detail: 'Only an owner of the project’s account can make this change',
  });
}

/**
 * 403 `owner-only` unless the identity is the environment owner (`isOwnerIdentity`: the Access door or the local
 * bypass) or the dev/stage service identity (#482 security review): the routes that judge repositories against the
 * environment owner's connection or list its installation stay the owner's until T-4 binds a connection per user,
 * whatever account a session user owns. `detail` says which route; the log and the problem are one shape.
 */
export function ownerOrServiceRefusal(c: WorkerContext<ApiEnv>, detail: string): Response | null {
  const identity = c.get('identity');
  if (isOwnerIdentity(identity, c.env) || identity.kind === 'service') {
    return null;
  }
  return ownerOnlyRefusal(c, detail);
}

export function projectNotFound(c: WorkerContext<ApiEnv>): Response {
  return problem(c, { type: 'project-not-found', title: 'Project not found', status: 404 });
}

/** The row's repository as a validated name, or a 500 problem for a row that holds something else. */
export function repoOf(c: WorkerContext<ApiEnv>, project: ProjectRow): RepoName | Response {
  try {
    return parseRepoName(project.repo);
  } catch (error: unknown) {
    if (!(error instanceof InvalidRepoNameError)) {
      throw error;
    }
    // Registry rows are validated on write (#15); one that is not is our data, so it never reaches a URL.
    c.get('logger').error('registry row holds an invalid repository name', { slug: project.slug });
    return problem(c, {
      type: 'project-invalid',
      title: 'The project has an invalid repository name',
      status: 500,
    });
  }
}
