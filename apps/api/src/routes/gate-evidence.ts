import { Hono } from 'hono';
import {
  checkGateConfirmationInput,
  checkGateRehearsalInput,
  type GateConfirmationDto,
  type GateRehearsalDto,
} from '@shared/contracts';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { GateEvidenceRepo, RateLimitsRepo, VerdictsRepo, rateWindowOf, retryAfterOf } from '@worker/db';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { trackerProjectOf } from '../projects/lookup';
import type { OwnerConnectionSource } from '../projects/owner-connection';
import { trackerWriteRefusal } from '../tracker/context';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';
import { ROLE_OF_VERDICT, judgeConsolePullRequest, requiredRuleOf } from './pr-gate';
import { pullRequestNumberOf } from './pull-requests';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';

/** Each confirmation reads the pull request from GitHub; ten are needed in all. */
export const GATE_EVIDENCE_WRITES_PER_WINDOW = 30;
const GATE_EVIDENCE_WINDOW_SECONDS = 60 * 60;

/**
 * The owner's evidence for the switch to the console gate (#1567): that a rehearsal took place, and that the owner
 * read every counted verdict of a pull request before merging it. Owner only. Neither route merges or switches
 * anything; `PUT …/gate-source` stays the owner's own act.
 */
export function createGateEvidenceRoutes(
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post(
      '/:slug/gate-rehearsals',
      trackerAccess(`POST ${P}/gate-rehearsals`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => recordRehearsal(c),
    )
    .post(
      '/:slug/prs/:number/gate-confirmations',
      trackerAccess(`POST ${P}/prs/:number/gate-confirmations`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => confirmVerdicts(c, github, owners),
    );
}

async function recordRehearsal(c: Context): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const refused = notCutOver(c);
  if (refused !== null) {
    return refused;
  }
  const input = checkGateRehearsalInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, input.field, input.detail);
  }
  const limited = await overLimit(c, project.slug);
  if (limited !== null) {
    return limited;
  }
  const { projectSlug } = input.value;
  const evidence = new GateEvidenceRepo(c.env.DB);
  if (!(await evidence.isRehearsed(project.slug, projectSlug))) {
    // One answer for a project of another account, an unknown one and one without the rehearsal's traces.
    return problem(c, {
      type: 'gate-rehearsal-incomplete',
      title: 'Conflict',
      status: 409,
      detail:
        'A rehearsal is another project of the account with a merged pull request a console review approved and one it sent back',
    });
  }
  const id = newUlid(Date.now());
  const at = new Date().toISOString();
  const audit = jobAuditOf(c, project.account_id, at, 'project.gate-rehearsal-recorded', project.slug, {
    rehearsal: projectSlug,
  });
  await evidence.recordRehearsal(
    { id, projectSlug: project.slug, rehearsalSlug: projectSlug, at, by: audit.actor },
    audit,
  );
  const body: GateRehearsalDto = { projectSlug, at };
  c.header('Cache-Control', 'no-store');
  return c.json(body, 201);
}

/**
 * The gate is judged afresh here, never taken from the page: the row is written only while it passes and the verdicts
 * the owner names are exactly the ones that count for the head the owner saw.
 */
async function confirmVerdicts(
  c: Context,
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const refused = notCutOver(c);
  if (refused !== null) {
    return refused;
  }
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const input = checkGateConfirmationInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, input.field, input.detail);
  }
  const limited = await overLimit(c, project.slug);
  if (limited !== null) {
    return limited;
  }
  // Read before the judgement: the insert refuses when a newer verdict exists than the one this saw.
  const newestVerdictId = await new VerdictsRepo(c.env.DB).newestIdOf(project.slug, number);
  const judged = await judgeConsolePullRequest(c, github, owners, number);
  if (judged instanceof Response) {
    return judged;
  }
  const { gate, target, gates, inForce } = judged;
  const { headSha, verdictIds } = input.value;
  if (target.headSha !== headSha) {
    return changed(c);
  }
  if (!gate.passed) {
    return problem(c, {
      type: 'gate-not-passed',
      title: 'Conflict',
      status: 409,
      detail: 'Verdicts are confirmed once the console’s gate passes for the pull request',
    });
  }
  const counted = inForce
    .filter((row) => gate.required.includes(ROLE_OF_VERDICT[row.role]))
    .map((row) => row.id);
  const named = new Set(verdictIds);
  if (newestVerdictId === null || named.size !== counted.length || !counted.every((id) => named.has(id))) {
    return changed(c);
  }
  const id = newUlid(Date.now());
  const at = new Date().toISOString();
  const audit = jobAuditOf(c, project.account_id, at, 'project.gate-merge-confirmed', project.slug, {
    pr: number,
    headSha,
    verdictIds: counted,
  });
  const written = await new GateEvidenceRepo(c.env.DB).confirm(
    {
      id,
      projectSlug: project.slug,
      pullRequestId: target.id,
      headSha,
      baseRef: target.baseRef,
      verdictIds: counted,
      neededSecurity: gate.required.includes('SECURITY'),
      requiredRule: requiredRuleOf(gates),
      newestVerdictId,
      at,
      by: audit.actor,
    },
    audit,
  );
  if (!written) {
    return changed(c);
  }
  const body: GateConfirmationDto = { number, headSha, at };
  c.header('Cache-Control', 'no-store');
  return c.json(body, 201);
}

function notCutOver(c: Context): Response | null {
  return trackerWriteRefusal(c, trackerProjectOf(trackerProjectOfContext(c)), {
    detail: 'The console judges merges once the project has moved to the console',
  });
}

function changed(c: Context): Response {
  return problem(c, {
    type: 'gate-verdicts-changed',
    title: 'Conflict',
    status: 409,
    detail: 'The pull request or its verdicts are not the ones you read; read them again',
  });
}

function invalid(c: Context, field: string, detail: string): Response {
  return problem(c, {
    type: 'gate-evidence-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });
}

async function overLimit(c: Context, slug: string): Promise<Response | null> {
  const at = Date.now();
  const hit = await new RateLimitsRepo(c.env.DB).hit(
    `gate-evidence:project:${slug}`,
    rateWindowOf(at, GATE_EVIDENCE_WINDOW_SECONDS),
    GATE_EVIDENCE_WRITES_PER_WINDOW,
  );
  return hit.allowed
    ? null
    : problem(c, {
        type: 'rate-limited',
        title: 'Too Many Requests',
        status: 429,
        detail: `At most ${String(GATE_EVIDENCE_WRITES_PER_WINDOW)} records per project and hour`,
        retryAfter: retryAfterOf(at, GATE_EVIDENCE_WINDOW_SECONDS),
      });
}
