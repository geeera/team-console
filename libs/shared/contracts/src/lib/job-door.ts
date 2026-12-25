import { isUlid } from './account';

/**
 * A job's project calls under the runner's own path (#1616, ADR 0006 R4). The runner sends
 * `/api/v1/projects/<slug>/<rest>` as `/api/v1/runner/jobs/<job>/project/<rest>`; the console takes the project from
 * the job's row.
 */

/** On every answer of the door, refusals included: an answer without it came from an older console or the perimeter. */
export const JOB_PROJECT_DOOR_HEADER = 'X-Console-Door';
export const JOB_PROJECT_DOOR_MARK = 'job-project';

/**
 * `metrics.reason` of a job whose project calls were redirected before they reached the console: the perimeter's sign-in
 * page answered them.
 */
export const CONSOLE_BLOCKED_REASON = 'console-blocked';

const PROJECT_PATH = /^\/api\/v1\/projects\/[a-z0-9][a-z0-9-]*\/(.+)$/s;

/** The door's path for a job's project call, or `null` when `pathAndQuery` is not one the door serves. */
export function jobProjectDoorPathOf(jobId: string, pathAndQuery: string): string | null {
  const queryAt = pathAndQuery.indexOf('?');
  const path = queryAt === -1 ? pathAndQuery : pathAndQuery.slice(0, queryAt);
  const query = queryAt === -1 ? '' : pathAndQuery.slice(queryAt);
  const rest = PROJECT_PATH.exec(path)?.[1];
  return isUlid(jobId) && rest !== undefined ? `/api/v1/runner/jobs/${jobId}/project/${rest}${query}` : null;
}
