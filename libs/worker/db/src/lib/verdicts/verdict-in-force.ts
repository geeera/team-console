/**
 * Whether a "changes requested" verdict was lifted on its commit (#1567, owner decision 2026-12-27): only a later
 * verdict of a review the owner asked for does it. A run's review never does, whatever the base branch. `verdict` is
 * the alias of a `verdicts` row.
 */
const liftedByOwnerSql = (verdict: string): string => `EXISTS (
  SELECT 1 FROM verdicts o JOIN jobs oj ON oj.id = o.job_id
  WHERE o.pull_request_id = ${verdict}.pull_request_id AND o.role = ${verdict}.role AND o.head_sha = ${verdict}.head_sha
    AND oj.requested_by = 'owner' AND (o.created_at, o.id) > (${verdict}.created_at, ${verdict}.id))`;

/** `verdict` asks for changes and still holds on its commit. */
export const changesRequestedHoldsSql = (verdict: string): string =>
  `(${verdict}.verdict = 'changes-requested' AND NOT ${liftedByOwnerSql(verdict)})`;

/**
 * The id of the verdict that speaks for a role on a pull request: "changes requested" that still holds on the head,
 * else the newest one. `pull` aliases `pull_requests`, `role` is an SQL expression.
 */
export const verdictInForceSql = (pull: string, role: string): string => `COALESCE(
  (SELECT r.id FROM verdicts r
   WHERE r.pull_request_id = ${pull}.id AND r.role = ${role} AND r.head_sha = ${pull}.head_sha
     AND ${changesRequestedHoldsSql('r')}
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1),
  (SELECT w.id FROM verdicts w WHERE w.pull_request_id = ${pull}.id AND w.role = ${role}
   ORDER BY w.created_at DESC, w.id DESC LIMIT 1))`;
