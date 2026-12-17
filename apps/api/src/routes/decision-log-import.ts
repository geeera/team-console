import { Hono } from 'hono';
import { OWNER_ACCOUNT_ID, type DecisionImportDto, type DecisionImportStatusDto } from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  DecisionImportsRepo,
  OwnerConnectionsRepo,
  type DecisionImportRecord,
  type NewAuditEvent,
  type ProjectRow,
} from '@worker/db';
import type { ApiEnv } from '../env';
import { actingOwnerUserIdOf } from '../auth/acting-owner';
import { userOrOwnerMiddleware } from '../auth/owner-only.middleware';
import { auditActorOf } from '../auth/scope';
import { findProject, projectNotFound, projectOwnerRefusal } from '../projects/lookup';

type Context = WorkerContext<ApiEnv>;

export function decisionImportDtoOf(record: DecisionImportRecord, project: ProjectRow): DecisionImportDto {
  return {
    id: record.id,
    project: project.slug,
    repo: project.repo,
    state: record.state,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    finishedAt: record.finishedAt,
    notBefore: record.state === 'running' ? record.cursor.notBefore : null,
    stats: record.stats,
    error: record.error,
  };
}

/**
 * Whether the project's history is the import's to read: a GitHub-tracked project of the owner account (the #1128
 * limit until T-4 binds a GitHub connection per account). A console-tracker project's decisions are in the log already.
 */
function isImportable(project: ProjectRow): boolean {
  return (
    project.account_id === OWNER_ACCOUNT_ID && project.provider === 'github' && project.tracker === 'github'
  );
}

/** The audit row of the owner's start or stop (#1445): the project slug and enums only. */
function importAudit(
  c: Context,
  project: ProjectRow,
  kind: 'decision-import.started' | 'decision-import.stopped',
  at: string,
  details: Readonly<Record<string, unknown>> = {},
): NewAuditEvent {
  const actor = auditActorOf(c.get('identity'));
  return {
    accountId: project.account_id,
    at,
    actorKind: actor.kind,
    actor: actor.actor,
    kind,
    target: project.slug,
    details,
    ipCountry: c.req.header('CF-IPCountry') ?? null,
  };
}

function conflict(c: Context, type: string, detail: string): Response {
  c.get('logger').info('decision import refused', { reason: type });
  return problem(c, { type, title: 'Conflict', status: 409, detail });
}

/** The project behind `:slug` for the account's owner; any other caller gets the lookup's 404 or a 403. */
async function ownedProject(c: Context): Promise<ProjectRow | Response> {
  const project = await findProject(c, c.req.param('slug') ?? '');
  if (project === null) {
    return projectNotFound(c);
  }
  return projectOwnerRefusal(c, project) ?? project;
}

/**
 * `GET|POST /api/v1/projects/:slug/decisions/import` and `POST …/import/stop` (#1327 S4): the one-time import of the
 * owner's answer comments from GitHub. Owner of the project's account only (`projectOwnerRefusal`: a member, a job
 * token and a runner get 403; a job never reaches here past `jobScopeMiddleware`); the writes also refuse the dev/stage
 * service identity (`userOrOwnerMiddleware`): starting an import is the owner's own act. Starting only queues a run: the Cron
 * advances it under a subrequest budget (`decision-log/import.ts`). A start after a stopped run resumes its cursor and
 * counts; after a finished one it reads everything again, and the log's UNIQUE indexes make that write nothing twice.
 */
export function createDecisionImportRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/decisions/import', async (c) => {
      const project = await ownedProject(c);
      if (project instanceof Response) {
        return project;
      }
      const latest = await new DecisionImportsRepo(c.env.DB).latest(project.slug);
      const connection = await new OwnerConnectionsRepo(c.env.DB).find(c.env.ENVIRONMENT);
      const body: DecisionImportStatusDto = {
        import: latest === null ? null : decisionImportDtoOf(latest, project),
        ownerLogin: connection?.login ?? null,
      };
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })
    .post('/:slug/decisions/import', userOrOwnerMiddleware, async (c) => {
      const project = await ownedProject(c);
      if (project instanceof Response) {
        return project;
      }
      if (!isImportable(project)) {
        return conflict(c, 'import-not-applicable', 'Only a GitHub-tracked project has answers to import');
      }
      const repo = new DecisionImportsRepo(c.env.DB);
      const latest = await repo.latest(project.slug);
      if (latest !== null && (latest.state === 'queued' || latest.state === 'running')) {
        return conflict(c, 'import-active', 'An import of this project is already running');
      }
      const requestedBy = await actingOwnerUserIdOf(c, project.account_id);
      if (requestedBy === null) {
        return conflict(c, 'import-requester-unknown', 'The account has no owner on record to start it');
      }
      const now = new Date().toISOString();
      const resumed = latest?.state === 'failed';
      const started = await repo.start({
        projectSlug: project.slug,
        requestedBy,
        now,
        resumes: resumed ? latest : null,
        audit: importAudit(c, project, 'decision-import.started', now, { resumed }),
      });
      if (started === 'active') {
        return conflict(c, 'import-active', 'An import of this project is already running');
      }
      c.get('logger').info('decision import queued', {
        slug: project.slug,
        importId: started.id,
        resumed,
      });
      return c.json(decisionImportDtoOf(started, project), 202);
    })
    .post('/:slug/decisions/import/stop', userOrOwnerMiddleware, async (c) => {
      const project = await ownedProject(c);
      if (project instanceof Response) {
        return project;
      }
      const now = new Date().toISOString();
      const stopped = await new DecisionImportsRepo(c.env.DB).stop(
        project.slug,
        now,
        importAudit(c, project, 'decision-import.stopped', now),
      );
      if (stopped === null) {
        return conflict(c, 'import-not-active', 'No import of this project is running');
      }
      c.get('logger').info('decision import stopped by the owner', {
        slug: project.slug,
        importId: stopped.id,
      });
      return c.json(decisionImportDtoOf(stopped, project));
    });
}
