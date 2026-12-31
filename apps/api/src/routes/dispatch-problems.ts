import { KIND_NOT_RUN, type JobKind } from '@shared/contracts';
import { problem, type ProblemExtensionValue, type WorkerContext } from '@worker/core';
import type { ApiEnv } from '../env';

type Context = WorkerContext<ApiEnv>;

/** Refusals shared by the routes that queue a job, and by the dispatch switch. */

/** 422 `access-source-hosted` (#706): a `subscription` project never runs on GitHub Actions. */
export function actionsOnSubscription(c: Context): Response {
  const extensions: Record<string, ProblemExtensionValue> = { field: 'dispatch' };
  return problem(c, {
    type: 'access-source-hosted',
    title: 'Invalid request',
    status: 422,
    detail:
      'A project on a subscription never runs on GitHub Actions: switch its access source to an API key first',
    extensions,
  });
}

/** 409 `kind-not-run` (#1734): no connected runner runs jobs of this kind, so one would only be refused again. */
export function kindNotRun(c: Context, kind: JobKind): Response {
  const extensions: Record<string, ProblemExtensionValue> = { kind };
  return problem(c, {
    type: KIND_NOT_RUN,
    title: 'Conflict',
    status: 409,
    detail: `No connected runner runs ${kind} jobs: update the runner to a release that does, or connect another one`,
    extensions,
  });
}
