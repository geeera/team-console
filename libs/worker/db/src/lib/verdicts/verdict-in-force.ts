import { REVIEW_JOB_ROLES } from '@shared/contracts';

/**
 * `job` is a review the owner asked for after `since`. One asked before cannot answer what came later (#1567), whenever
 * its verdict lands. `job` is the alias of a `jobs` row.
 */
export const askedByOwnerSinceSql = (job: string, since: string): string =>
  `(${job}.requested_by = 'owner' AND ${job}.parent_job_id IS NULL AND ${job}.created_at > ${since})`;

/**
 * Whether a "changes requested" verdict was lifted on its commit (#1567, owner decision 2026-12-27): only the verdict
 * of a review the owner asked for after it does it. A run's review never does, whatever the base branch. `verdict` is
 * the alias of a `verdicts` row. The commit counts, not the pull request that carries it.
 */
const liftedByOwnerSql = (verdict: string): string => `EXISTS (
  SELECT 1 FROM verdicts o JOIN jobs oj ON oj.id = o.job_id
  WHERE o.project_slug = ${verdict}.project_slug AND o.head_sha = ${verdict}.head_sha AND o.role = ${verdict}.role
    AND ${askedByOwnerSinceSql('oj', `${verdict}.created_at`)})`;

/** `verdict` asks for changes and still holds on its commit, in every pull request of the project with that head. */
export const changesRequestedHoldsSql = (verdict: string): string =>
  `(${verdict}.verdict = 'changes-requested' AND NOT ${liftedByOwnerSql(verdict)})`;

/**
 * The id of the verdict that speaks for a role on a pull request: "changes requested" that still holds on the head,
 * whichever pull request of the project it was given on, else the newest one of its own. `pull` aliases
 * `pull_requests`, `role` is an SQL expression.
 */
const verdictInForceSql = (pull: string, role: string): string => `COALESCE(
  (SELECT r.id FROM verdicts r
   WHERE r.project_slug = ${pull}.project_slug AND r.head_sha = ${pull}.head_sha AND r.role = ${role}
     AND ${changesRequestedHoldsSql('r')}
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1),
  (SELECT w.id FROM verdicts w WHERE w.pull_request_id = ${pull}.id AND w.role = ${role}
   ORDER BY w.created_at DESC, w.id DESC LIMIT 1))`;

/** The ids of the verdicts in force on a pull request, one per role that has any. */
export const verdictsInForceSql = (pull: string): string =>
  `(SELECT ${verdictInForceSql(pull, 'roles.value')} FROM json_each('${JSON.stringify(REVIEW_JOB_ROLES)}') roles)`;
