import type { Context, MiddlewareHandler } from 'hono';
import { JOB_PROJECT_DOOR_HEADER, JOB_PROJECT_DOOR_MARK, isUlid } from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import type { Identity } from './auth.types';
import { jobIdentityOf } from './job-auth';
import { bearerOf } from './local-job';
import { RUNNER_JWT_HEADER, RUNNER_PATH_PREFIX } from './runner-auth';

/**
 * A job's project calls under the runner's own path (#1616, ADR 0006 R4): `/api/v1/runner/jobs/<job>/project/<rest>`
 * is `/api/v1/projects/<the job's project>/<rest>`, for a live job token presented by the runner that holds the job
 * and for nothing else. It exists because the perimeter in front of an environment may let only `/api/v1/runner/*`
 * through. No session, Access header, service identity or local stand-in is read here.
 *
 * The door authenticates once and hands the canonical request to the same app, so the job scope, the route inventory,
 * the CSRF rule, the matrix, idempotency, limits and audit judge the one path they already know.
 */

type JobIdentity = Extract<Identity, { kind: 'job' }>;
type AppFetch = (request: Request, env: ApiEnv, ctx?: ExecutionContext) => Response | Promise<Response>;

const DOOR_MARK = '/project/';
const JOBS_PREFIX = `${RUNNER_PATH_PREFIX}jobs/`;
/** Spellings that could name another path than the one judged here; refused, never normalised. */
const AMBIGUOUS = /%2e|%2f|%5c|%25|\\|%[01][0-9a-f]|%7f/i;

/** Headers the canonical request never carries: every credential, the browser's and the perimeter's included. */
const isCredentialHeader = (name: string): boolean =>
  ['authorization', 'cookie', RUNNER_JWT_HEADER.toLowerCase()].includes(name) ||
  name.startsWith('cf-access-');

/**
 * Identities the door admitted, by the very `Request` object it made. A client cannot put anything here: the map is
 * private to this module and its keys never leave the isolate.
 */
const ADMITTED = new WeakMap<Request, JobIdentity>();

/** The job identity the door gave this request, or `null` for every request that came from outside. */
export function admittedJobOf(request: Request): JobIdentity | null {
  return ADMITTED.get(request) ?? null;
}

/**
 * The job id and the rest of the project path, or `null` when the path is not exactly the door's. `pathname` is the URL
 * parser's: plain and encoded dot segments are resolved before it, so such a path never names the door at all.
 */
export function jobProjectPathOf(pathname: string): { jobId: string; rest: string } | null {
  if (!pathname.startsWith(JOBS_PREFIX) || AMBIGUOUS.test(pathname)) {
    return null;
  }
  const markAt = pathname.indexOf(DOOR_MARK, JOBS_PREFIX.length);
  if (markAt === -1) {
    return null;
  }
  const jobId = pathname.slice(JOBS_PREFIX.length, markAt);
  const rest = pathname.slice(markAt + DOOR_MARK.length);
  if (!isUlid(jobId) || rest.split('/').some((segment) => ['', '.', '..'].includes(segment))) {
    return null;
  }
  return { jobId, rest };
}

function executionCtxOf(c: Context): ExecutionContext | undefined {
  try {
    return c.executionCtx as ExecutionContext;
  } catch {
    // Hono throws when the app was called without one (a test); a route then runs its tail work inline.
    return undefined;
  }
}

export function jobProjectDoor(dispatch: AppFetch): MiddlewareHandler<WorkerHonoEnv<ApiEnv>> {
  const answer = answerThrough(dispatch);
  return async (c) => {
    const response = await answer(c);
    // Refusals carry the mark too: without it a runner could not tell this door's 401 from an older console's.
    const marked = new Response(response.body, response);
    marked.headers.set(JOB_PROJECT_DOOR_HEADER, JOB_PROJECT_DOOR_MARK);
    return marked;
  };
}

function answerThrough(dispatch: AppFetch): (c: WorkerContext<ApiEnv>) => Promise<Response> {
  return async (c) => {
    const logger = c.get('logger');
    const url = new URL(c.req.url);
    const target = jobProjectPathOf(url.pathname);
    if (target === null) {
      return problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
    }
    const bearer = bearerOf(c.req.header('Authorization'));
    if (bearer.kind !== 'job-token') {
      const type = bearer.kind === 'none' ? 'job-token-missing' : 'job-token-invalid';
      logger.warn('job token rejected', { reason: type });
      return problem(c, { type, title: 'Unauthorized', status: 401 });
    }
    const identity = await jobIdentityOf(c, bearer.token, logger);
    if (identity instanceof Response) {
      return identity;
    }
    if (identity.kind !== 'job' || identity.jobId !== target.jobId) {
      logger.warn('job token rejected', {
        reason: 'job-path-mismatch',
        jobId: identity.kind === 'job' ? identity.jobId : null,
      });
      return problem(c, { type: 'job-path-mismatch', title: 'Forbidden', status: 403 });
    }

    const canonical = `/api/v1/projects/${identity.projectSlug}/${target.rest}`;
    url.pathname = canonical;
    if (url.pathname !== canonical) {
      // The URL parser read another path than the one judged.
      return problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
    }
    const headers = new Headers([...c.req.raw.headers].filter(([name]) => !isCredentialHeader(name)));
    headers.set('X-Request-Id', c.get('requestId'));
    const request = new Request(new Request(url, c.req.raw), { headers });
    ADMITTED.set(request, identity);
    return dispatch(request, c.env, executionCtxOf(c));
  };
}
