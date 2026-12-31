import { env } from 'cloudflare:test';
import {
  ITEM_STATUSES,
  OWNER_ACCOUNT_ID,
  type ItemDto,
  type ItemRequestDto,
  type ItemStatus,
} from '@shared/contracts';
import { LABELS_SEED } from '@worker/db';
import { createApiApp } from '../app';
import {
  newKey,
  countRows,
  jobActor,
  pullRequestsGitHub,
  seedAsk,
  seedItem,
  seedTrackerProject,
  seedWorkItems,
  send,
  sendAsService,
  sendWithoutIdentity,
  seedPullRequest,
  slugOf,
  type SeededProject,
} from '../testing/tracker-kit';
import type { TestJob } from '../testing/local-job-kit';
import { createBody, noteBody, ownerMessageId, seedChatTurn, sendAction } from '../testing/chat-action-kit';
import { cancelJobsInFlight, seedClaimedJob, seedClaimedRunStep, sendAsJob } from '../testing/runner-kit';
import { seedReviewWorld } from '../testing/verdict-kit';
import { seedMembership, seedSessionUser, sendAsSession, type SessionUser } from '../testing/session-kit';
import { JOB_ROLES, type JobRole } from './job-roles';
import {
  TRACKER_MATRIX,
  isJobRoute,
  isRefusedToJobKind,
  isTrackerMatrixRoute,
  matrixRefusal,
  type TrackerRoute,
} from './tracker-matrix';

// #444: the tracker's route matrix, cell by cell — every tracker route × the owner, each job role (the local
// stand-in, through the real auth seam), a job of another project and the service identity. A refusal writes nothing.

type Who = 'owner' | JobRole;
type Expected = { readonly status: number; readonly slug?: string };

const P = '/api/v1/projects';
const EDITORS: readonly Who[] = ['pm', 'architect', 'orchestrator'];
const STATUS_MOVERS: readonly Who[] = ['dev', 'dev-light', 'dev-heavy', 'qa'];
const DEVELOPERS: readonly Who[] = ['dev', 'dev-light', 'dev-heavy'];

const ok = (status: number): Expected => ({ status });
const refused = (slug: string, status = 403): Expected => ({ status, slug });

interface Scenario {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  readonly ifMatch?: string;
  /** The item numbers a job of this scenario holds. */
  readonly items?: readonly number[];
  /** The job id a job of this scenario names (a claimed job of the project, for the lineage rule of #612). */
  readonly jobId?: string;
}

interface Row {
  readonly route: TrackerRoute;
  /** A label for a second scenario of the same route (comment kinds). */
  readonly variant?: string;
  readonly setup: (project: SeededProject) => Promise<Scenario>;
  readonly expect: (who: Who) => Expected;
  /** What an admitted read answers a session member and owner, when it is not 200 on this stack. */
  readonly admittedRead?: Expected;
  /** What a session owner meets when it is not the local owner's answer (#1555: only the uploader continues an upload). */
  readonly sessionOwner?: Expected;
}

async function item(
  project: SeededProject,
  input: Record<string, unknown> = {},
): Promise<{ path: string; number: number }> {
  const { path, key } = await seedItem(project, input);
  return { path, number: Number(key.split('-').at(-1)) };
}

async function sprint(project: SeededProject): Promise<string> {
  const response = await send('POST', `${P}/${project.slug}/sprints`, {});
  if (response.status !== 201) {
    throw new Error(`seeding a sprint answered ${String(response.status)}`);
  }
  return `${P}/${project.slug}/sprints/1`;
}

const reads = (route: TrackerRoute, path: (project: SeededProject) => Promise<string>): Row => ({
  route,
  setup: async (project) => ({ method: 'GET', path: await path(project) }),
  expect: () => ok(200),
});

/** A queued job of the project (#467), through Run now as the owner. */
async function job(project: SeededProject): Promise<string> {
  const response = await send('POST', `${P}/${project.slug}/jobs`, { kind: 'chat' });
  if (response.status !== 201) {
    throw new Error(`seeding a job answered ${String(response.status)}`);
  }
  return ((await response.json()) as { id: string }).id;
}

/** #1553: an open `comment.note` proposal of the project's live `chat` job on a fresh item; its id. */
async function seedProposal(project: SeededProject): Promise<string> {
  const { number } = await item(project);
  const turn = await seedChatTurn(project, 'Что по задаче?');
  const response = await sendAction(project, turn, noteBody(turn, number, 1));
  if (response.status !== 201) {
    throw new Error(`seeding a proposal answered ${String(response.status)}: ${await response.text()}`);
  }
  return ((await response.json()) as { id: string }).id;
}

/** Revision 1 of the project's team configuration, saved by the owner (#687). */
async function teamConfigRevision(project: SeededProject): Promise<string> {
  const response = await send(
    'PUT',
    `${P}/${project.slug}/team-config`,
    { config: { schema: 'team-config/v1' } },
    { ifMatch: '"0"' },
  );
  if (response.status !== 200) {
    throw new Error(`seeding a team configuration answered ${String(response.status)}`);
  }
  return `${P}/${project.slug}/team-config/revisions/1`;
}

/** #687: a read of the account (owner, member) that no job makes. */
const accountReads = (route: TrackerRoute, path: (project: SeededProject) => Promise<string>): Row => ({
  route,
  setup: async (project) => ({ method: 'GET', path: await path(project) }),
  expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
});

/**
 * #1555: a file of the project written straight to D1 and R2 (created long ago, so the account's hourly upload limit
 * never sees the many scenarios of this file), sent on a fresh item unless `uploading`, whose multipart upload it names.
 */
let seededFiles = 0;
async function seededFile(
  project: SeededProject,
  options: { uploading?: boolean } = {},
): Promise<{ id: string; number: number }> {
  seededFiles += 1;
  const id = `01M6YSNJ0000000000FS${String(seededFiles).padStart(6, '0')}`;
  const key = `a/${OWNER_ACCOUNT_ID}/${id}`;
  const bucket = (env as unknown as { FILES: R2Bucket }).FILES;
  const { number } = await item(project);
  if (options.uploading === true) {
    const upload = await bucket.createMultipartUpload(key);
    await env.DB.prepare(
      `INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, state, upload_id, client_key, created_at)
       VALUES (?1, ?2, ?3, 'shot.png', 10, 'uploading', ?4, ?5, '2026-01-01T00:00:00.000Z')`,
    )
      .bind(id, OWNER_ACCOUNT_ID, project.slug, upload.uploadId, `matrix-file-${String(seededFiles)}`)
      .run();
    return { id, number };
  }
  await bucket.put(key, new Uint8Array(10));
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state, client_key,
         created_at, ready_at)
       VALUES (?1, ?2, ?3, 'shot.png', 10, 'image/png', 'image', 'ready', ?4, '2026-01-01T00:00:00.000Z',
         '2026-01-01T00:00:00.000Z')`,
    ).bind(id, OWNER_ACCOUNT_ID, project.slug, `matrix-file-${String(seededFiles)}`),
    env.DB.prepare(
      `INSERT INTO attachment_links (attachment_id, item_id, created_at)
       SELECT ?1, id, '2026-01-01T00:00:00.000Z' FROM items WHERE project_slug = ?2 AND number = ?3`,
    ).bind(id, project.slug, number),
  ]);
  return { id, number };
}

/** #1555: the people read a sent file; a stand-in job has no runner, so the reader rule finds nothing for it. */
const fileRead = (route: TrackerRoute, path: (project: SeededProject) => Promise<string>): Row => ({
  route,
  setup: async (project) => ({ method: 'GET', path: await path(project) }),
  expect: (who) => (who === 'owner' ? ok(200) : refused('attachment-not-found', 404)),
});

const ROWS: readonly Row[] = [
  // #687 (ADR 0009 d.9): the account reads the document and its history, a job only its resolved view; the owner writes.
  accountReads(`GET ${P}/:slug/team-config`, async (project) => `${P}/${project.slug}/team-config`),
  accountReads(
    `GET ${P}/:slug/team-config/revisions`,
    async (project) => `${P}/${project.slug}/team-config/revisions`,
  ),
  accountReads(`GET ${P}/:slug/team-config/revisions/:n`, teamConfigRevision),
  reads(
    `GET ${P}/:slug/team-config/resolved`,
    async (project) => `${P}/${project.slug}/team-config/resolved`,
  ),
  {
    route: `PUT ${P}/:slug/team-config`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/team-config`,
      body: { config: { schema: 'team-config/v1', preset: 'economy' } },
      ifMatch: '"0"',
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/team-config/reset`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/team-config/reset`,
      body: { preset: 'economy' },
      ifMatch: '"0"',
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  {
    // The owner is admitted and reads GitHub; this GitHub has no project.yml, so the owner's answer is the 422.
    route: `POST ${P}/:slug/team-config/import`,
    setup: async (project) => ({ method: 'POST', path: `${P}/${project.slug}/team-config/import`, body: {} }),
    expect: (who) => (who === 'owner' ? refused('team-config-import-invalid', 422) : refused('owner-only')),
  },
  // #467: the queue and its run log are read by every actor of the project; Run now and placement are the owner's.
  reads(`GET ${P}/:slug/jobs`, async (project) => `${P}/${project.slug}/jobs`),
  reads(`GET ${P}/:slug/jobs/:id`, async (project) => `${P}/${project.slug}/jobs/${await job(project)}`),
  reads(
    `GET ${P}/:slug/jobs/:id/events`,
    async (project) => `${P}/${project.slug}/jobs/${await job(project)}/events`,
  ),
  reads(`GET ${P}/:slug/runner-policy`, async (project) => `${P}/${project.slug}/runner-policy`),
  {
    route: `POST ${P}/:slug/jobs`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/jobs`,
      body: { kind: 'slot-dev' },
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `PUT ${P}/:slug/runner-policy`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/runner-policy`,
      body: { mode: 'any' },
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  // #1039: the owner starts and stops a console run and cancels a job; every actor reads the run and a job's
  // children; the orchestrator job alone mints children, of itself.
  {
    route: `POST ${P}/:slug/orchestration/start`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/orchestration/start`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/orchestration/stop`,
    setup: async (project) => {
      const started = await send('POST', `${P}/${project.slug}/orchestration/start`, {});
      if (started.status !== 201) {
        throw new Error(`starting a run answered ${String(started.status)}`);
      }
      return { method: 'POST', path: `${P}/${project.slug}/orchestration/stop`, body: {} };
    },
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/orchestration/continue`,
    setup: async (project) => {
      const started = await send('POST', `${P}/${project.slug}/orchestration/start`, {});
      if (started.status !== 201) {
        throw new Error(`starting a run answered ${String(started.status)}`);
      }
      return { method: 'POST', path: `${P}/${project.slug}/orchestration/continue`, body: {} };
    },
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  reads(`GET ${P}/:slug/orchestration`, async (project) => `${P}/${project.slug}/orchestration`),
  accountReads(
    `GET ${P}/:slug/orchestration/run`,
    async (project) => `${P}/${project.slug}/orchestration/run`,
  ),
  accountReads(`GET ${P}/:slug/team/graph`, async (project) => `${P}/${project.slug}/team/graph`),
  accountReads(`GET ${P}/:slug/goal`, async (project) => `${P}/${project.slug}/goal`),
  accountReads(
    `GET ${P}/:slug/orchestration/runs`,
    async (project) => `${P}/${project.slug}/orchestration/runs`,
  ),
  accountReads(`GET ${P}/:slug/orchestration/runs/:run`, async (project) => {
    const started = await send('POST', `${P}/${project.slug}/orchestration/start`, {});
    if (started.status !== 201) {
      throw new Error(`starting a run answered ${String(started.status)}`);
    }
    const { runId } = (await started.json()) as { runId: string };
    return `${P}/${project.slug}/orchestration/runs/${runId}`;
  }),
  {
    route: `POST ${P}/:slug/jobs/:id/cancel`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/jobs/${await job(project)}/cancel`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  reads(
    `GET ${P}/:slug/jobs/:id/children`,
    async (project) => `${P}/${project.slug}/jobs/${await job(project)}/children`,
  ),
  {
    route: `POST ${P}/:slug/jobs/:id/children`,
    setup: async (project) => {
      // #1035: a console run's step; any other orchestrator kind is refused past the matrix (child-parent-kind), and
      // so is a step without a run (#1131).
      const { jobId } = await seedClaimedRunStep(project.slug);
      await seedWorkItems(project.slug, [1]);
      return {
        method: 'POST',
        path: `${P}/${project.slug}/jobs/${jobId}/children`,
        body: { role: 'dev', items: [1] },
        jobId,
      };
    },
    // The orchestrator job alone, the owner included among the refused.
    expect: (who) => (who === 'orchestrator' ? ok(201) : refused('child-role')),
  },
  // #17 (ADR 0011): the account and the `pm` job read the thread; the account reads the status; the owner and the
  // `pm` job read what is unanswered; the owner sends and wakes; the project's live `chat` job alone replies.
  {
    route: `GET ${P}/:slug/chat`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/chat` }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('chat-role')),
  },
  {
    route: `GET ${P}/:slug/chat/messages/:id`,
    setup: async (project) => ({
      method: 'GET',
      path: `${P}/${project.slug}/chat/messages/${await ownerMessageId(project, 'What is left?')}`,
    }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('chat-role')),
  },
  accountReads(`GET ${P}/:slug/chat/status`, async (project) => `${P}/${project.slug}/chat/status`),
  {
    route: `GET ${P}/:slug/chat/unanswered`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/chat/unanswered` }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('chat-role')),
  },
  {
    route: `POST ${P}/:slug/chat`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/chat`,
      body: { body: 'What is left?', clientKey: newKey() },
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    // Admitted, the owner hears that nothing waits for a reply on a fresh project.
    route: `POST ${P}/:slug/chat/wake`,
    setup: async (project) => ({ method: 'POST', path: `${P}/${project.slug}/chat/wake`, body: {} }),
    expect: (who) => (who === 'owner' ? refused('chat-nothing-pending', 409) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/chat/replies`,
    setup: async (project) => {
      const { jobId } = await seedClaimedJob(project.slug, 'chat');
      return {
        method: 'POST',
        path: `${P}/${project.slug}/chat/replies`,
        body: { body: 'Two items left.', clientKey: `${jobId}:1` },
        jobId,
      };
    },
    // The `pm` role alone, the owner included among the refused; the route then requires a live `chat` job.
    expect: (who) => (who === 'pm' ? ok(201) : refused('chat-reply-role')),
  },
  // #1553: the account and the `pm` job read the cards; the `pm` job writes one (the route then requires a live
  // `chat` job and a recent owner message); the owner taps one.
  {
    route: `GET ${P}/:slug/chat/actions`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/chat/actions` }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('chat-role')),
  },
  {
    route: `POST ${P}/:slug/chat/actions`,
    setup: async (project) => {
      const turn = await seedChatTurn(project, 'Заведи задачу про экспорт');
      return {
        method: 'POST',
        path: `${P}/${project.slug}/chat/actions`,
        body: createBody(turn),
        jobId: turn.jobId,
      };
    },
    expect: (who) => (who === 'pm' ? ok(201) : refused('chat-action-role')),
  },
  {
    route: `POST ${P}/:slug/chat/actions/:id/confirm`,
    setup: async (project) => {
      const id = await seedProposal(project);
      return { method: 'POST', path: `${P}/${project.slug}/chat/actions/${id}/confirm`, body: {} };
    },
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/chat/actions/:id/dismiss`,
    setup: async (project) => {
      const id = await seedProposal(project);
      return { method: 'POST', path: `${P}/${project.slug}/chat/actions/${id}/dismiss`, body: {} };
    },
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  // #1555 (ADR 0016): files. Upload and delete are the owner's; the account reads the limits; reads pass the comments'
  // read row and then the reader rule; the owner and the `pm` job link a file to an item (the link rule after).
  accountReads(
    `GET ${P}/:slug/attachments/limits`,
    async (project) => `${P}/${project.slug}/attachments/limits`,
  ),
  {
    route: `POST ${P}/:slug/attachments`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/attachments`,
      body: { name: 'shot.png', sizeBytes: 10, clientKey: newKey().slice(0, 60) },
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    // The owner is admitted; a JSON body is not the part's octets, so the route answers the part length.
    route: `PUT ${P}/:slug/attachments/:id/parts/:n`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/attachments/${(await seededFile(project, { uploading: true })).id}/parts/1`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? refused('attachment-part-length', 422) : refused('owner-only')),
    // Another owner of the account did not start this upload, so it is not there for them.
    sessionOwner: refused('attachment-not-found', 404),
  },
  {
    route: `POST ${P}/:slug/attachments/:id/complete`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/attachments/${(await seededFile(project, { uploading: true })).id}/complete`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? refused('attachment-invalid', 422) : refused('owner-only')),
    sessionOwner: refused('attachment-not-found', 404),
  },
  {
    route: `DELETE ${P}/:slug/attachments/:id`,
    setup: async (project) => ({
      method: 'DELETE',
      path: `${P}/${project.slug}/attachments/${(await seededFile(project)).id}`,
    }),
    expect: (who) => (who === 'owner' ? ok(204) : refused('owner-only')),
  },
  fileRead(
    `GET ${P}/:slug/attachments/:id`,
    async (project) => `${P}/${project.slug}/attachments/${(await seededFile(project)).id}`,
  ),
  fileRead(
    `GET ${P}/:slug/attachments/:id/content`,
    async (project) => `${P}/${project.slug}/attachments/${(await seededFile(project)).id}/content`,
  ),
  reads(`GET ${P}/:slug/items/:key/attachments`, async (project) => {
    const { number } = await seededFile(project);
    return `${P}/${project.slug}/items/${String(number)}/attachments`;
  }),
  {
    route: `POST ${P}/:slug/items/:key/attachments`,
    setup: async (project) => {
      const file = await seededFile(project);
      const { number } = await item(project);
      return {
        method: 'POST',
        path: `${P}/${project.slug}/items/${String(number)}/attachments`,
        body: { ids: [file.id] },
      };
    },
    expect: (who) =>
      who === 'owner'
        ? ok(200)
        : who === 'pm'
          ? refused('attachment-not-found', 404)
          : refused('attachment-link-role'),
  },
  // #1171: design revisions. The owner and the `ui-designer` job holding the issue read (#1266); the owner creates
  // and withdraws; that job answers. Admitted, each meets the route's own answer on a fresh project (none of them
  // reads GitHub here).
  {
    route: `GET ${P}/:slug/designs/:issue/revisions`,
    setup: async (project) => ({
      method: 'GET',
      path: `${P}/${project.slug}/designs/781/revisions`,
      items: [781],
    }),
    expect: (who) => (who === 'owner' || who === 'ui-designer' ? ok(200) : refused('design-revision-role')),
  },
  {
    route: `GET ${P}/:slug/designs/:issue/revisions/:id`,
    setup: async (project) => ({
      method: 'GET',
      path: `${P}/${project.slug}/designs/781/revisions/01JF0000000000000000000000`,
      items: [781],
    }),
    expect: (who) =>
      who === 'owner' || who === 'ui-designer'
        ? refused('design-revision-not-found', 404)
        : refused('design-revision-role'),
  },
  {
    route: `POST ${P}/:slug/designs/:issue/revisions`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/designs/781/revisions`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? refused('design-revision-invalid', 422) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/designs/:issue/revisions/:id/withdraw`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/designs/781/revisions/01JF0000000000000000000000/withdraw`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? refused('design-revision-not-found', 404) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/designs/:issue/revisions/:id/outcome`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/designs/781/revisions/01JF0000000000000000000000/outcome`,
      body: { question: { text: 'Какой тон?' } },
      items: [781],
    }),
    expect: (who) =>
      who === 'ui-designer' ? refused('design-revision-not-found', 404) : refused('design-revision-role'),
  },
  // #670: the account reads the dispatch, the owner switches it (`pull` here: no GitHub call).
  accountReads(`GET ${P}/:slug/dispatch`, async (project) => `${P}/${project.slug}/dispatch`),
  {
    route: `PUT ${P}/:slug/dispatch`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/dispatch`,
      body: { dispatch: 'pull' },
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  // #1106: the switch's state and readiness are the owner's to read.
  accountReads(`GET ${P}/:slug/gate-source`, async (project) => `${P}/${project.slug}/gate-source`),
  // #1103: which gate decides the project's merges is the owner's alone. `github`, because the switch to `console`
  // is held on a fresh project (#1137, 409 `gate-source-held`: routes/pr-gate.spec.ts) after the matrix admits.
  {
    route: `PUT ${P}/:slug/gate-source`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/gate-source`,
      body: { gateSource: 'github' },
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  // #1567: admitted, the owner meets the routes' own refusals (routes/gate-evidence.spec.ts has the 201s).
  {
    route: `POST ${P}/:slug/gate-rehearsals`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/gate-rehearsals`,
      body: { projectSlug: 'no-such-project' },
    }),
    expect: (who) => (who === 'owner' ? refused('gate-rehearsal-incomplete', 409) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/prs/:number/gate-confirmations`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/prs/404/gate-confirmations`,
      body: { headSha: 'a'.repeat(40), verdictIds: ['01M6YSNJ000000000000000001'] },
    }),
    expect: (who) => (who === 'owner' ? refused('pull-request-not-found', 404) : refused('owner-only')),
  },
  // #1037: the account reads the schedule, the owner sets it (switched off here: no consent needed).
  accountReads(`GET ${P}/:slug/schedule`, async (project) => `${P}/${project.slug}/schedule`),
  {
    route: `PUT ${P}/:slug/schedule`,
    setup: async (project) => ({
      method: 'PUT',
      path: `${P}/${project.slug}/schedule`,
      body: { enabled: false, timezone: 'Europe/Kyiv', entries: [] },
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  // #759: the account reads the rendered workflow. This stack is served on http://api.test, not on the configured
  // CONSOLE_PUBLIC_ORIGIN, so an admitted owner gets the 503 behind the gate (routes/actions-setup.spec.ts has the 200).
  {
    route: `GET ${P}/:slug/actions-setup/workflow`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/actions-setup/workflow` }),
    expect: (who) => (who === 'owner' ? refused('console-origin-misconfigured', 503) : refused('owner-only')),
    admittedRead: refused('console-origin-misconfigured', 503),
  },
  // #759 PR 3: the readiness check is the owner's (every call mints); a member is refused like a job. Admitted, the
  // owner gets the same 503 as above on this stack, before any GitHub call.
  {
    route: `GET ${P}/:slug/actions-setup`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/actions-setup` }),
    expect: (who) => (who === 'owner' ? refused('console-origin-misconfigured', 503) : refused('owner-only')),
  },
  // #759 PR 4: the workflow pull request is the owner's; admitted, the owner gets the same 503 on this stack, before
  // any GitHub call (routes/actions-workflow-pr.spec.ts has the 201).
  {
    route: `POST ${P}/:slug/actions-setup/workflow-pr`,
    setup: async (project) => ({ method: 'POST', path: `${P}/${project.slug}/actions-setup/workflow-pr` }),
    expect: (who) => (who === 'owner' ? refused('console-origin-misconfigured', 503) : refused('owner-only')),
  },
  reads(`GET ${P}/:slug/items`, async (project) => `${P}/${project.slug}/items`),
  reads(`GET ${P}/:slug/items/:key`, async (project) => (await item(project)).path),
  reads(`GET ${P}/:slug/items/:key/events`, async (project) => `${(await item(project)).path}/events`),
  reads(`GET ${P}/:slug/items/:key/comments`, async (project) => `${(await item(project)).path}/comments`),
  reads(`GET ${P}/:slug/items/:key/asks`, async (project) => `${(await item(project)).path}/asks`),
  reads(`GET ${P}/:slug/items/:key/decisions`, async (project) => `${(await item(project)).path}/decisions`),
  reads(`GET ${P}/:slug/items/:key/requests`, async (project) => `${(await item(project)).path}/requests`),
  // #445: the project-wide feeds; the requests row is the `?state=` form.
  reads(`GET ${P}/:slug/decisions`, async (project) => `${P}/${project.slug}/decisions`),
  reads(`GET ${P}/:slug/requests`, async (project) => `${P}/${project.slug}/requests?state=pending`),
  reads(`GET ${P}/:slug/sprints`, async (project) => `${P}/${project.slug}/sprints`),
  reads(`GET ${P}/:slug/sprints/:number`, sprint),
  reads(`GET ${P}/:slug/labels`, async (project) => `${P}/${project.slug}/labels`),
  reads(`GET ${P}/:slug/prs`, async (project) => `${P}/${project.slug}/prs`),
  reads(`GET ${P}/:slug/prs/:number`, async (project) => {
    await env.DB.prepare(
      `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
         updated_at, synced_at)
       VALUES (?1, '1', 1, 'PR', 'feature/x', ?2, 'dev', 'open', 'https://github.com/acme/x/pull/1', ?3, ?3)`,
    )
      .bind(project.slug, 'a'.repeat(40), '2026-11-09T00:00:00.000Z')
      .run();
    return `${P}/${project.slug}/prs/1`;
  }),
  reads(`GET ${P}/:slug/prs/:number/items`, async (project) => `${P}/${project.slug}/prs/1/items`),
  // #1103: admitted, a number the console does not hold is the route's 404, before any provider read
  // (routes/pr-gate.spec.ts has the 200).
  {
    route: `GET ${P}/:slug/prs/:number/gate`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/prs/404/gate` }),
    expect: () => refused('pull-request-not-found', 404),
    admittedRead: refused('pull-request-not-found', 404),
  },
  // #1106: the verdict texts are the account's to read, never a job's (routes/pr-gate.spec.ts has the 200).
  {
    route: `GET ${P}/:slug/prs/:number/verdicts`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/prs/404/verdicts` }),
    expect: (who) => (who === 'owner' ? refused('pull-request-not-found', 404) : refused('owner-only')),
    admittedRead: refused('pull-request-not-found', 404),
  },
  // #1556 slice 2: the author's text for the owner is the account's, never a job's; a path that names no number is the
  // route's 400 before any GitHub read (routes/pr-summary.spec.ts has the 200 and the member's read).
  {
    route: `GET ${P}/:slug/prs/:number/summary`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/prs/x/summary` }),
    expect: (who) => (who === 'owner' ? refused('pull-request-number', 400) : refused('owner-only')),
    admittedRead: refused('pull-request-number', 400),
  },
  // #1567: the review roles reach the route, which answers its own 403 to a job that reviews nothing; every other actor
  // gets the same one from the row (routes/pr-review-input.spec.ts has the 200).
  {
    route: `GET ${P}/:slug/prs/:number/review-input`,
    setup: async (project) => ({ method: 'GET', path: `${P}/${project.slug}/prs/404/review-input` }),
    expect: () => refused('review-input-refused'),
  },
  {
    route: `POST ${P}/:slug/prs/:number/reviews`,
    setup: async (project) => {
      await seedPullRequest(project.slug, 3);
      const { jobId } = await seedClaimedJob(project.slug);
      return { method: 'POST', path: `${P}/${project.slug}/prs/3/reviews`, body: { roles: ['qa'] }, jobId };
    },
    // #612: the orchestrator job alone among the roles; #1636: and the owner.
    expect: (who) => (who === 'orchestrator' || who === 'owner' ? ok(201) : refused('review-request-role')),
  },
  {
    route: `POST ${P}/:slug/prs/:number/verdicts`,
    setup: async (project) => {
      await seedPullRequest(project.slug, 4);
      return { method: 'POST', path: `${P}/${project.slug}/prs/4/verdicts`, body: {} };
    },
    // #1102: the review roles alone reach the route (which then judges the empty body); every other actor is
    // refused by the row before the body is read.
    expect: (who) =>
      who === 'qa' || who === 'reviewer' || who === 'security'
        ? refused('verdict-invalid', 422)
        : refused('verdict-role'),
  },
  {
    route: `POST ${P}/:slug/items`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/items`,
      body: { title: 'New', kind: 'chore' },
    }),
    // The transition table: only the editing roles create items.
    expect: (who) => (who === 'owner' || EDITORS.includes(who) ? ok(201) : refused('transition-role')),
  },
  {
    route: `PATCH ${P}/:slug/items/:key`,
    setup: async (project) => {
      const { path, number } = await item(project, { kind: 'feature', status: 'approved' });
      return { method: 'PATCH', path, body: { status: 'in-progress' }, ifMatch: '"1"', items: [number] };
    },
    // dev*/qa move the status of an item they hold; security changes flags only; the rest edit nothing.
    expect: (who) =>
      who === 'owner' || EDITORS.includes(who) || STATUS_MOVERS.includes(who)
        ? ok(200)
        : refused('transition-role'),
  },
  {
    // #456: the queue is the owner's and the PM's; a lone item is a no-op 200, so the refusal is all the row tests.
    route: `POST ${P}/:slug/items/:key/queue`,
    setup: async (project) => {
      const { path, number } = await item(project, { kind: 'feature', status: 'approved' });
      return {
        method: 'POST',
        path: `${path}/queue`,
        body: { move: 'first' },
        ifMatch: '"1"',
        items: [number],
      };
    },
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('queue-role')),
  },
  {
    route: `POST ${P}/:slug/items/:key/comments`,
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project)).path}/comments`,
      body: { body: 'A comment' },
    }),
    expect: () => ok(201),
  },
  {
    route: `POST ${P}/:slug/items/:key/comments`,
    variant: 'kind: note',
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project)).path}/comments`,
      body: { kind: 'note', body: 'A note' },
    }),
    expect: (who) => (who === 'owner' ? refused('comment-kind') : ok(201)),
  },
  {
    route: `POST ${P}/:slug/items/:key/comments`,
    variant: 'kind: decision',
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project)).path}/comments`,
      body: { kind: 'decision', body: 'We ship it' },
    }),
    expect: (who) => (who === 'owner' || who === 'dev-light' ? refused('comment-kind') : ok(201)),
  },
  // #1324: links are item writes of every role; a change that changes nothing is a 200 all the same.
  reads(`GET ${P}/:slug/items/:key/links`, async (project) => `${(await item(project)).path}/links`),
  {
    route: `PUT ${P}/:slug/items/:key/links/:kind/:target`,
    setup: async (project) => {
      const epic = await item(project);
      return { method: 'PUT', path: `${(await item(project)).path}/links/parent/${String(epic.number)}` };
    },
    expect: () => ok(200),
  },
  {
    route: `DELETE ${P}/:slug/items/:key/links/:kind/:target`,
    setup: async (project) => {
      const epic = await item(project);
      return { method: 'DELETE', path: `${(await item(project)).path}/links/parent/${String(epic.number)}` };
    },
    expect: () => ok(200),
  },
  {
    route: `POST ${P}/:slug/items/:key/pr-links`,
    setup: async (project) => {
      const { path, number } = await item(project, { kind: 'feature', status: 'approved' });
      return {
        method: 'POST',
        path: `${path}/pr-links`,
        // #1567: the head branch names the item.
        body: {
          number: 7,
          url: `https://github.com/acme/${project.slug}/pull/7`,
          headRef: `feature/${String(number)}-x`,
        },
        items: [number],
      };
    },
    // #445: the developers (of an item they hold) and the orchestrator; nobody else, the owner included.
    expect: (who) => (who === 'orchestrator' || DEVELOPERS.includes(who) ? ok(201) : refused('pr-link-role')),
  },
  {
    route: `POST ${P}/:slug/sprints`,
    setup: async (project) => ({ method: 'POST', path: `${P}/${project.slug}/sprints`, body: {} }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(201) : refused('sprint-role')),
  },
  {
    route: `PATCH ${P}/:slug/sprints/:number`,
    setup: async (project) => ({
      method: 'PATCH',
      path: await sprint(project),
      body: { description: 'Goal' },
    }),
    expect: (who) => (who === 'owner' || who === 'pm' ? ok(200) : refused('sprint-role')),
  },
  {
    route: `POST ${P}/:slug/labels`,
    setup: async (project) => ({
      method: 'POST',
      path: `${P}/${project.slug}/labels`,
      body: { name: 'agent:matrix', color: 'ededed' },
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/items/:key/asks`,
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project)).path}/asks`,
      body: { category: 'scope', ask: 'Ship it now?', commands: ['approve', 'reject'] },
    }),
    expect: (who) => (who === 'owner' || DEVELOPERS.includes(who) ? refused('ask-role') : ok(201)),
  },
  {
    route: `POST ${P}/:slug/items/:key/decisions`,
    setup: async (project) => {
      const { path } = await item(project);
      const ask = await seedAsk(path);
      return {
        method: 'POST',
        path: `${path}/decisions`,
        body: { command: 'approve', askId: ask.id, via: 'web' },
      };
    },
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/items/:key/requests`,
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project, { kind: 'feature', status: 'approved' })).path}/requests`,
      body: { kind: 'sprint', target: 'next' },
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/items/:key/events/scrub`,
    setup: async (project) => ({
      method: 'POST',
      path: `${(await item(project)).path}/events/scrub`,
      body: {},
    }),
    expect: (who) => (who === 'owner' ? ok(201) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/sprints/:number/scrub`,
    setup: async (project) => ({
      method: 'POST',
      path: `${await sprint(project)}/scrub`,
      body: { fields: ['description'] },
    }),
    expect: (who) => (who === 'owner' ? ok(200) : refused('owner-only')),
  },
  {
    route: `POST ${P}/:slug/requests/:id/handled`,
    setup: async (project) => {
      const { path } = await item(project, { kind: 'feature', status: 'approved' });
      const request = (await (
        await send('POST', `${path}/requests`, { kind: 'sprint', target: 'next' })
      ).json()) as ItemRequestDto;
      return {
        method: 'POST',
        path: `${P}/${project.slug}/requests/${String(request.id)}/handled`,
        body: { result: 'applied' },
      };
    },
    expect: (who) => (who === 'pm' ? ok(200) : refused('request-handled-role')),
  },
];

const TABLES = [
  'items',
  'item_events',
  'item_labels',
  'comments',
  'sprints',
  'labels',
  'asks',
  'owner_decisions',
  'item_requests',
  'jobs',
  'team_config_revisions',
] as const;

async function snapshot(slug: string): Promise<number[]> {
  return Promise.all(TABLES.map((table) => countRows(table, slug)));
}

/** The head branch a pr-link row's body names, which the scripted GitHub answers for its pull request. */
function headRefOf(body: unknown): string {
  const headRef =
    typeof body === 'object' && body !== null ? (body as { headRef?: unknown }).headRef : undefined;
  return typeof headRef === 'string' ? headRef : 'feature/x';
}

async function sendAs(scenario: Scenario, job?: TestJob): Promise<Response> {
  return send(scenario.method, scenario.path, scenario.body, {
    // The pr-link row's pull request exists on GitHub (#529) on the row's branch; no other row reads it.
    github: pullRequestsGitHub((number) => (number === 7 ? headRefOf(scenario.body) : null)).github,
    ...(scenario.ifMatch === undefined ? {} : { ifMatch: scenario.ifMatch }),
    ...(job === undefined ? {} : { job }),
  });
}

async function expectOutcome(response: Response, expected: Expected, label: string): Promise<void> {
  expect(response.status, label).toBe(expected.status);
  if (expected.slug !== undefined) {
    expect(await slugOf(response), label).toBe(expected.slug);
  }
}

const label = (row: Row): string => (row.variant === undefined ? row.route : `${row.route} (${row.variant})`);
const WHO: readonly Who[] = ['owner', ...JOB_ROLES];

// The claimed parents of the reviews and children rows (#612, #1039) would otherwise pile up past the account's
// entitled concurrency (#746): D1 is shared by the file's cases, and each case seeds its own jobs.
beforeEach(async () => {
  await cancelJobsInFlight();
});

describe('the route matrix covers the tracker', () => {
  // The decision import (#1327 S4) sits under `…/decisions` but is not a tracker route: a `project` row of the
  // route-scope inventory, owner-only (routes/decision-log-import.spec.ts).
  const trackerRoutes = [
    ...new Set(
      createApiApp()
        .routes.filter(
          (route) =>
            route.method !== 'ALL' &&
            !route.path.startsWith('/api/v1/projects/:slug/decisions/import') &&
            /^\/api\/v1\/projects\/:slug\/(items|sprints|labels|prs|requests|decisions|jobs|runner-policy|team-config|dispatch|gate-source|gate-rehearsals|schedule|actions-setup|orchestration|chat|team\/graph|goal|attachments|designs\/:issue\/revisions)\b/.test(
              route.path,
            ),
        )
        .map((route) => `${route.method} ${route.path}`),
    ),
  ];

  it('lists every tracker route of the app, and none that does not exist', () => {
    expect(trackerRoutes.length).toBeGreaterThan(0);
    expect([...trackerRoutes].sort()).toEqual(Object.keys(TRACKER_MATRIX).sort());
  });

  it('has a scenario for every row', () => {
    expect([...new Set(ROWS.map((row) => row.route))].sort()).toEqual(Object.keys(TRACKER_MATRIX).sort());
  });

  it('matches a row’s concrete paths, never a longer or another path', () => {
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/items/TC-1')).toBe(true);
    // The router's path (`c.req.path`) has its one trailing slash dropped already (strict: false); see below.
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/items/TC-1/')).toBe(false);
    expect(isTrackerMatrixRoute('DELETE', '/api/v1/projects/acme/items/TC-1')).toBe(false);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/items/TC-1/x')).toBe(false);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/inbox')).toBe(false);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/requests')).toBe(true);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme/decisions')).toBe(true);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/acme')).toBe(false);
    expect(isTrackerMatrixRoute('GET', '/api/v1/projects/a/b/items')).toBe(false);
    expect(isTrackerMatrixRoute('POST', '/api/v1/projects/acme/issues/1/answer')).toBe(false);
  });

  it('admits a job on the requests path only with ?state= (#529), and on its read models', () => {
    const withState = (name: string): boolean => name === 'state';
    const bare = (): boolean => false;
    expect(isJobRoute('GET', '/api/v1/projects/acme/requests', withState)).toBe(true);
    expect(isJobRoute('GET', '/api/v1/projects/acme/requests', bare)).toBe(false);
    expect(isJobRoute('GET', '/api/v1/projects/acme/items/TC-1/requests', bare)).toBe(true);
    expect(isJobRoute('GET', '/api/v1/projects/acme/sprint', bare)).toBe(true);
    expect(isJobRoute('GET', '/api/v1/projects/acme/embed-origins', withState)).toBe(false);
  });
});

// #462: every job role decided on every row. A `Record<JobRole, …>`, so a role added to JOB_ROLES does not compile
// here until each row is decided for it; the rows below list what a role is refused, everything else it reaches.
const OWNER_ROWS: readonly TrackerRoute[] = [
  `POST ${P}/:slug/labels`,
  // #467: Run now and placement are the owner's.
  `POST ${P}/:slug/jobs`,
  `PUT ${P}/:slug/runner-policy`,
  `POST ${P}/:slug/items/:key/decisions`,
  `POST ${P}/:slug/items/:key/requests`,
  `POST ${P}/:slug/items/:key/events/scrub`,
  `POST ${P}/:slug/sprints/:number/scrub`,
  // #687: the team configuration's writes and the account's reads of it; a job reads `…/resolved` only.
  `GET ${P}/:slug/team-config`,
  `GET ${P}/:slug/team-config/revisions`,
  `GET ${P}/:slug/team-config/revisions/:n`,
  `PUT ${P}/:slug/team-config`,
  `POST ${P}/:slug/team-config/reset`,
  `POST ${P}/:slug/team-config/import`,
  // #670: the dispatch is the account's to read and the owner's to switch.
  `GET ${P}/:slug/dispatch`,
  `PUT ${P}/:slug/dispatch`,
  // #1103: the gate source is the owner's to switch; #1106: and to read with its readiness.
  `GET ${P}/:slug/gate-source`,
  `PUT ${P}/:slug/gate-source`,
  // #1567: the evidence that opens the switch.
  `POST ${P}/:slug/gate-rehearsals`,
  `POST ${P}/:slug/prs/:number/gate-confirmations`,
  // #1037: the schedule is the account's to read and the owner's to set.
  `GET ${P}/:slug/schedule`,
  `PUT ${P}/:slug/schedule`,
  // #1106: the verdict texts are the account's to read.
  `GET ${P}/:slug/prs/:number/verdicts`,
  // #1556 slice 2: so is the PR author's text for the owner; no job reads it, so no model does.
  `GET ${P}/:slug/prs/:number/summary`,
  // #759: the rendered runner workflow is the account's to read; no job needs it. The readiness check is the owner's.
  `GET ${P}/:slug/actions-setup/workflow`,
  `GET ${P}/:slug/actions-setup`,
  // #759 PR 4: the workflow pull request is the owner's alone.
  `POST ${P}/:slug/actions-setup/workflow-pr`,
  // #1039: a console run is started and stopped, and a job cancelled, by the owner alone.
  `POST ${P}/:slug/orchestration/start`,
  `POST ${P}/:slug/orchestration/stop`,
  // #1035: Continue of a waiting run is the owner's too.
  `POST ${P}/:slug/orchestration/continue`,
  `POST ${P}/:slug/jobs/:id/cancel`,
  // #1036: the run view is the account's to read.
  `GET ${P}/:slug/orchestration/run`,
  // #1242: so are the run history and an older run's story.
  `GET ${P}/:slug/orchestration/runs`,
  `GET ${P}/:slug/orchestration/runs/:run`,
  // #1153: the team graph is the account's to read.
  `GET ${P}/:slug/team/graph`,
  // #1324: «До цели» is the account's to read.
  `GET ${P}/:slug/goal`,
  // #17: the chat's status is the account's to read; a message and a wake are the owner's.
  `GET ${P}/:slug/chat/status`,
  `POST ${P}/:slug/chat`,
  `POST ${P}/:slug/chat/wake`,
  // #1553: a tap on a chat action's card is the owner's.
  `POST ${P}/:slug/chat/actions/:id/confirm`,
  `POST ${P}/:slug/chat/actions/:id/dismiss`,
  // #1171: a design revision is created and withdrawn by the owner alone.
  `POST ${P}/:slug/designs/:issue/revisions`,
  `POST ${P}/:slug/designs/:issue/revisions/:id/withdraw`,
  // #1555: files are uploaded and deleted by the owner; the limits are the account's to read.
  `GET ${P}/:slug/attachments/limits`,
  `POST ${P}/:slug/attachments`,
  `PUT ${P}/:slug/attachments/:id/parts/:n`,
  `POST ${P}/:slug/attachments/:id/complete`,
  `DELETE ${P}/:slug/attachments/:id`,
];
const PLANNING_ROWS: readonly TrackerRoute[] = [
  `POST ${P}/:slug/sprints`,
  `PATCH ${P}/:slug/sprints/:number`,
  `POST ${P}/:slug/items/:key/queue`,
];
const PM_ROWS: readonly TrackerRoute[] = [`POST ${P}/:slug/requests/:id/handled`];
const ASK_ROW: TrackerRoute = `POST ${P}/:slug/items/:key/asks`;
const PR_LINK_ROW: TrackerRoute = `POST ${P}/:slug/items/:key/pr-links`;
// #612: review jobs are the orchestrator's to request.
const REVIEW_ROW: TrackerRoute = `POST ${P}/:slug/prs/:number/reviews`;
// #1102: verdicts are the review roles' to record.
const VERDICT_ROW: TrackerRoute = `POST ${P}/:slug/prs/:number/verdicts`;
// #1567: a review job's read of its own pull request.
const REVIEW_INPUT_ROW: TrackerRoute = `GET ${P}/:slug/prs/:number/review-input`;
// #1039: child jobs are the orchestrator's to mint.
const CHILD_ROW: TrackerRoute = `POST ${P}/:slug/jobs/:id/children`;
// #17: the thread, what is unanswered and the reply are the `pm` job's among the roles.
const CHAT_PM_ROWS: readonly TrackerRoute[] = [
  `GET ${P}/:slug/chat`,
  `GET ${P}/:slug/chat/messages/:id`,
  `GET ${P}/:slug/chat/unanswered`,
  `POST ${P}/:slug/chat/replies`,
  // #1553: the cards are read and written by the `pm` job among the roles.
  `GET ${P}/:slug/chat/actions`,
  `POST ${P}/:slug/chat/actions`,
];
// #1171: design revisions are read and answered by the `ui-designer` job among the roles.
const DESIGN_ROWS: readonly TrackerRoute[] = [
  `GET ${P}/:slug/designs/:issue/revisions`,
  `GET ${P}/:slug/designs/:issue/revisions/:id`,
  `POST ${P}/:slug/designs/:issue/revisions/:id/outcome`,
];
const TEAM_REFUSED: readonly TrackerRoute[] = [
  ...OWNER_ROWS,
  ...PLANNING_ROWS,
  ...PM_ROWS,
  ...CHAT_PM_ROWS,
  ...DESIGN_ROWS,
];
const NON_LINKERS: readonly TrackerRoute[] = [...TEAM_REFUSED, PR_LINK_ROW, REVIEW_ROW, CHILD_ROW];

const NON_LINKERS_AND_VERDICT: readonly TrackerRoute[] = [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW];
const UI_DESIGNER_REFUSED: readonly TrackerRoute[] = NON_LINKERS_AND_VERDICT.filter(
  (route) => !DESIGN_ROWS.includes(route),
);

// #1555: a file is linked to an item by the owner and the `pm` job alone.
const FILE_LINK_ROW: TrackerRoute = `POST ${P}/:slug/items/:key/attachments`;

const REFUSED_ROWS: Readonly<Record<JobRole, readonly TrackerRoute[]>> = {
  pm: [...OWNER_ROWS, ...DESIGN_ROWS, PR_LINK_ROW, REVIEW_ROW, CHILD_ROW, VERDICT_ROW, REVIEW_INPUT_ROW],
  architect: [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  orchestrator: [...TEAM_REFUSED, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  dev: [...TEAM_REFUSED, ASK_ROW, REVIEW_ROW, CHILD_ROW, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  'dev-light': [
    ...TEAM_REFUSED,
    ASK_ROW,
    REVIEW_ROW,
    CHILD_ROW,
    VERDICT_ROW,
    REVIEW_INPUT_ROW,
    FILE_LINK_ROW,
  ],
  'dev-heavy': [
    ...TEAM_REFUSED,
    ASK_ROW,
    REVIEW_ROW,
    CHILD_ROW,
    VERDICT_ROW,
    REVIEW_INPUT_ROW,
    FILE_LINK_ROW,
  ],
  qa: [...NON_LINKERS, FILE_LINK_ROW],
  reviewer: [...NON_LINKERS, FILE_LINK_ROW],
  security: [...NON_LINKERS, FILE_LINK_ROW],
  devops: [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  analyst: [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  scribe: [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  'ux-designer': [...NON_LINKERS, VERDICT_ROW, REVIEW_INPUT_ROW, FILE_LINK_ROW],
  'ui-designer': [...UI_DESIGNER_REFUSED, FILE_LINK_ROW],
};

// #466: the `member` actor is decided on every row — reads only until the tables know a `user` actor (T-3).
describe('the member actor is decided on every row', () => {
  const routes = Object.keys(TRACKER_MATRIX) as TrackerRoute[];
  const member = { kind: 'member', userId: '01M6YSNJ00000000000000VS01' } as const;

  // #759 PR 3: the one read a member may not make, because each call mints a token at GitHub.
  // #17: what the PM has not answered is the owner's and the PM's, not a member's.
  const readsRefusedToMembers: ReadonlySet<string> = new Set([
    `GET ${P}/:slug/actions-setup`,
    `GET ${P}/:slug/chat/unanswered`,
    // #1106: the gate-source switch's readiness names the account's runners; it is the owner's.
    `GET ${P}/:slug/gate-source`,
    // #1567: a review job's own read; people read the pull request itself.
    `GET ${P}/:slug/prs/:number/review-input`,
    // #1171: design revisions are owner text the designer acts on; members only look at the board (addendum §0 Q10).
    `GET ${P}/:slug/designs/:issue/revisions`,
    `GET ${P}/:slug/designs/:issue/revisions/:id`,
  ]);

  it.each(routes)('%s', (route) => {
    const rule = TRACKER_MATRIX[route];
    const isRead = route.startsWith('GET ') && !readsRefusedToMembers.has(route);
    expect(rule.member, 'a member reads everything but the reads named above, and writes nothing yet').toBe(
      isRead,
    );
    expect(matrixRefusal(rule, member)).toBe(isRead ? null : rule.refusal);
  });

  // Through the whole app: a session user who is a `member` of the project's account, a session `owner` of it,
  // and a session owner of another account (404, the same as a slug that does not exist). The project is the
  // environment owner's (so the scenarios' seeding through the local bypass works); the session users are members
  // of that account.
  describe.each(ROWS.map((row) => [label(row), row] as const))('%s', (_, row) => {
    let owner: SessionUser;
    let member: SessionUser;
    let stranger: SessionUser;

    beforeAll(async () => {
      owner = await seedSessionUser('owner');
      await seedMembership(OWNER_ACCOUNT_ID, owner.userId, 'owner');
      member = await seedSessionUser('member');
      await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
      stranger = await seedSessionUser('owner');
    });

    it('as a session owner, a session member and an owner of another account', async () => {
      const project = await seedTrackerProject();
      const scenario = await row.setup(project);
      const before = await snapshot(project.slug);
      const sendAs = (user: SessionUser) =>
        sendAsSession(user, scenario.method, scenario.path, scenario.body, {
          // The same scripted GitHub as the job column's: the import row reads it once the owner is admitted (#687).
          github: pullRequestsGitHub((number) => (number === 7 ? headRefOf(scenario.body) : null)).github,
          ...(scenario.ifMatch === undefined ? {} : { headers: { 'If-Match': scenario.ifMatch } }),
        });

      const strangerResponse = await sendAs(stranger);
      await expectOutcome(strangerResponse, refused('project-not-found', 404), 'another account');
      expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);

      const memberResponse = await sendAs(member);
      const rule = TRACKER_MATRIX[row.route];
      await expectOutcome(
        memberResponse,
        scenario.method === 'GET' && rule.member ? (row.admittedRead ?? ok(200)) : refused(rule.refusal),
        'member',
      );
      if (scenario.method !== 'GET') {
        expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
      }

      const expected = row.sessionOwner ?? row.expect('owner');
      await expectOutcome(await sendAs(owner), expected, 'session owner');
    });
  });
});

describe('every job role is decided on every row', () => {
  const routes = Object.keys(TRACKER_MATRIX) as TrackerRoute[];
  const cells = JOB_ROLES.flatMap((role) => routes.map((route) => [role, route] as const));

  it.each(cells)('%s on %s', (role, route) => {
    const rule = TRACKER_MATRIX[route];
    expect(Object.keys(rule.job).sort(), 'the row decides exactly the job roles').toEqual(
      [...JOB_ROLES].sort(),
    );
    const actor = { kind: 'job', role, projectSlug: 'acme', jobId: 'job-1', items: [] } as const;
    const isRefused = REFUSED_ROWS[role].includes(route);
    expect(matrixRefusal(rule, actor)).toBe(isRefused ? rule.refusal : null);
  });
});

// #1553: a `chat` job holds a `pm` token and reads untrusted text, so it writes its replies and nothing else.
describe('a chat job reads what the pm reads and writes only its replies', () => {
  const REPLY: TrackerRoute = `POST ${P}/:slug/chat/replies`;
  const ACTIONS: TrackerRoute = `POST ${P}/:slug/chat/actions`;
  const WRITES: readonly TrackerRoute[] = [REPLY, ACTIONS];
  const concrete = (route: string): [string, string] => {
    const [method = '', path = ''] = route.split(' ');
    return [method, path.replace(/:[a-z]+/g, 'x')];
  };

  it.each(Object.keys(TRACKER_MATRIX) as TrackerRoute[])('%s', (route) => {
    const [method, path] = concrete(route);
    expect(isRefusedToJobKind('chat', method, path)).toBe(method !== 'GET' && !WRITES.includes(route));
    // Any other kind, and a stand-in that names none, keeps its role's rows.
    expect(isRefusedToJobKind('slot-pm', method, path)).toBe(false);
    expect(isRefusedToJobKind('constructor', method, path)).toBe(false);
    expect(isRefusedToJobKind(undefined, method, path)).toBe(false);
  });

  it.each(
    ROWS.map(
      (row) => [row.variant === undefined ? row.route : `${row.route} (${row.variant})`, row] as const,
    ),
  )('answers %s through the app', async (_, row) => {
    const project = await seedTrackerProject();
    const { method, path, body, ifMatch, items, jobId } = await row.setup(project);
    const asPm = {
      role: 'pm',
      ...(items === undefined ? {} : { items }),
      ...(jobId === undefined ? {} : { jobId }),
    };
    const options = { job: { ...asPm, kind: 'chat' }, ...(ifMatch === undefined ? {} : { ifMatch }) };
    const response = await send(method, path, body, options);
    if (method === 'GET' || WRITES.includes(row.route)) {
      const expected = row.expect('pm');
      expect(response.status).toBe(expected.status);
      return;
    }
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ type: 'https://team-console/problems/chat-kind' });
  });

  it('is refused by the job row’s kind with a real job token, and writes nothing', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { status: 'proposed' });
    const { runner, jobToken } = await seedClaimedJob(project.slug, 'chat');
    const before = await countRows('item_events', project.slug);
    const asChat = async (method: string, url: string, body?: unknown): Promise<Response> =>
      sendAsJob(runner, jobToken, method, url, body);
    for (const [url, body] of [
      [`${P}/${project.slug}/items`, { title: 'Planted', body: '', kind: 'feature', status: 'proposed' }],
      [`${path}/comments`, { kind: 'note', body: 'Planted' }],
      [`${path}/asks`, { category: 'scope', ask: 'Planted?' }],
      [`${path}/decisions`, { command: 'approve' }],
      [`${P}/${project.slug}/orchestration/start`, {}],
    ] as const) {
      const response = await asChat('POST', url, body);
      expect(response.status, url).toBe(403);
      expect(await response.json()).toMatchObject({ type: 'https://team-console/problems/chat-kind' });
    }
    expect((await asChat('GET', path)).status).toBe(200);
    expect((await asChat('GET', `${P}/${project.slug}/chat/unanswered`)).status).toBe(200);
    expect(await countRows('item_events', project.slug)).toBe(before);
  });
});

// #1567: a run's step, its developer's task and its review write what their skills' commands write, below their
// role's rows.
const KIND_WRITES: readonly (readonly [string, readonly TrackerRoute[]])[] = [
  [
    'orchestrate',
    [
      `PATCH ${P}/:slug/items/:key`,
      `PUT ${P}/:slug/items/:key/links/:kind/:target`,
      `POST ${P}/:slug/items/:key/comments`,
      `POST ${P}/:slug/prs/:number/reviews`,
      `POST ${P}/:slug/jobs/:id/children`,
    ],
  ],
  [
    'task',
    [
      `PATCH ${P}/:slug/items/:key`,
      `POST ${P}/:slug/items/:key/comments`,
      `POST ${P}/:slug/items/:key/pr-links`,
    ],
  ],
  ['review', [`POST ${P}/:slug/prs/:number/verdicts`]],
];

describe.each(KIND_WRITES)('the writes of a job of kind %s', (kind, writes) => {
  it.each(Object.keys(TRACKER_MATRIX) as TrackerRoute[])('%s', (route) => {
    const [method = '', path = ''] = route.split(' ');
    const refused = isRefusedToJobKind(kind, method, path.replace(/:[a-z]+/g, 'x'));
    expect(refused).toBe(method !== 'GET' && !writes.includes(route));
  });
});

describe.each(['orchestrate', 'task'])('a job of kind %s', (kind) => {
  it('answers a write its role is refused too with the row’s own refusal', async () => {
    const project = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(project.slug, kind);
    const response = await sendAsJob(runner, jobToken, 'POST', `${P}/${project.slug}/sprints`, {});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      type: 'https://team-console/problems/sprint-role',
      detail: 'Sprints are planned by the owner and the PM',
      reason: kind === 'task' ? 'dev' : 'orchestrator',
    });
  });

  it('is judged by the job row’s kind with a real job token, and a refusal writes nothing', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { status: 'approved' });
    const { runner, jobToken } = await seedClaimedJob(project.slug, kind);
    const before = await countRows('item_events', project.slug);
    for (const [url, body, slug] of [
      [
        `${P}/${project.slug}/items`,
        { title: 'New', body: '', kind: 'feature', status: 'proposed' },
        'job-kind',
      ],
      // A developer asks the owner nothing, whatever its kind.
      [`${path}/asks`, { category: 'scope', ask: 'More?' }, kind === 'task' ? 'ask-role' : 'job-kind'],
    ] as const) {
      const response = await sendAsJob(runner, jobToken, 'POST', url, body);
      expect(response.status, url).toBe(403);
      expect(await response.json()).toMatchObject({ type: `https://team-console/problems/${slug}` });
    }
    const decision = await sendAsJob(runner, jobToken, 'POST', `${path}/comments`, {
      kind: 'decision',
      body: 'We agreed',
    });
    expect(decision.status).toBe(403);
    expect(await decision.json()).toMatchObject({ type: 'https://team-console/problems/comment-kind' });
    expect(await countRows('item_events', project.slug)).toBe(before);
    const note = await sendAsJob(runner, jobToken, 'POST', `${path}/comments`, { kind: 'note', body: 'Why' });
    expect(note.status).toBe(201);
  });
});

describe('a job of kind review', () => {
  it('writes nothing on the items its role may comment on, and reads them', async () => {
    const world = await seedReviewWorld();
    const { path } = await seedItem(world.project, { status: 'approved' });
    const before = await countRows('item_events', world.project.slug);
    const asReview = (method: string, url: string, body?: unknown): Promise<Response> =>
      sendAsJob(world.reviewer, world.reviewToken, method, url, body);
    const comment = await asReview('POST', `${path}/comments`, { kind: 'note', body: 'Looks fine' });
    expect(comment.status).toBe(403);
    expect(await slugOf(comment)).toBe('job-kind');
    expect((await asReview('GET', path)).status).toBe(200);
    expect(await countRows('item_events', world.project.slug)).toBe(before);
  });
});

// #462: the job scope and the router judge one path. `createWorkerApp` routes with `strict: false`, which drops one
// trailing slash before matching, so `…/items/` is the items route for both; `…/items//` is a route for neither.
describe('a trailing slash is judged as the router judges it', () => {
  it('lets a job reach a matrix route with one trailing slash, as the owner does', async () => {
    const project = await seedTrackerProject();
    const path = `${P}/${project.slug}/items/`;
    expect((await send('GET', path)).status).toBe(200);
    expect((await send('GET', path, undefined, { job: jobActor('dev') })).status).toBe(200);
  });

  it('refuses a job a path no route matches (two trailing slashes) before any route, 403 owner-only', async () => {
    const project = await seedTrackerProject();
    const path = `${P}/${project.slug}/items//`;
    expect((await send('GET', path)).status).toBe(404);
    const response = await send('GET', path, undefined, { job: jobActor('dev') });
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('owner-only');
  });

  it('keeps a write with one trailing slash under the matrix and the transition table', async () => {
    const project = await seedTrackerProject();
    const path = `${P}/${project.slug}/items/`;
    const refused = await send('POST', path, { title: 'New', kind: 'chore' }, { job: jobActor('dev') });
    expect(refused.status).toBe(403);
    expect(await slugOf(refused)).toBe('transition-role');
    expect((await send('POST', path, { title: 'New', kind: 'chore' }, { job: jobActor('pm') })).status).toBe(
      201,
    );
  });
});

describe.each(ROWS.map((row) => [label(row), row] as const))('%s', (_, row) => {
  it.each(WHO)('as %s', async (who) => {
    const project = await seedTrackerProject();
    const scenario = await row.setup(project);
    const before = await snapshot(project.slug);
    const job =
      who === 'owner' ? undefined : jobActor(who, scenario.jobId ?? `job-${who}`, scenario.items ?? []);
    const expected = row.expect(who);
    await expectOutcome(await sendAs(scenario, job), expected, `${who} on ${label(row)}`);
    if (expected.status >= 400) {
      expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    }
  });

  it('answers 404 project-not-found to a job of another project, whatever its role, writing nothing', async () => {
    const project = await seedTrackerProject();
    const other = await seedTrackerProject();
    const scenario = await row.setup(project);
    const before = await snapshot(project.slug);
    for (const role of ['pm', 'orchestrator', 'dev']) {
      const job: TestJob = { ...jobActor(role), items: scenario.items ?? [], projectSlug: other.slug };
      await expectOutcome(
        await sendAs(scenario, job),
        refused('project-not-found', 404),
        `${role} of another project`,
      );
    }
    expect(await snapshot(project.slug)).toEqual(before);
  });

  it('answers 403 owner-only to the service identity and 401 without one, writing nothing', async () => {
    const project = await seedTrackerProject();
    const scenario = await row.setup(project);
    const before = await snapshot(project.slug);
    await expectOutcome(
      await sendAsService(scenario.method, scenario.path, scenario.body),
      refused('owner-only'),
      'service',
    );
    expect((await sendWithoutIdentity(scenario.method, scenario.path)).status).toBe(401);
    expect(await snapshot(project.slug)).toEqual(before);
  });
});

describe('a job of another project cannot tell a missing project from a foreign one', () => {
  it('gets the same 404 for a slug that does not exist', async () => {
    const own = await seedTrackerProject();
    const response = await send('GET', `${P}/no-such-project/items`, undefined, {
      job: { ...jobActor('pm'), projectSlug: own.slug },
    });
    await expectOutcome(response, refused('project-not-found', 404), 'missing project');
  });
});

// R5 over HTTP: the owner-semantic changes stay owner-only for every role, PM and orchestrator included.
describe('R5: owner-only transitions stay owner-only for every role', () => {
  const changes: [string, Record<string, unknown>, Record<string, unknown>, string][] = [
    ['approving a proposed item', { kind: 'feature' }, { status: 'approved' }, 'approve'],
    [
      'approving a design',
      { kind: 'feature', status: 'approved' },
      { addLabels: ['design:approved'] },
      'design-approved',
    ],
    [
      'setting an owner flag',
      { kind: 'feature', status: 'approved' },
      { addLabels: ['owner:scope'] },
      'owner-flag',
    ],
    [
      'closing the demo item',
      { kind: 'chore', status: 'qa', labels: ['team:demo'] },
      { status: 'done' },
      'close-demo',
    ],
  ];

  it.each(changes)(
    '%s is 403 transition-owner-only to every role, and the owner’s to make',
    async (_, seed, body, reason) => {
      const project = await seedTrackerProject();
      const { path, number } = await item(project, seed);
      for (const role of JOB_ROLES) {
        const response = await send('PATCH', path, body, {
          ifMatch: '"1"',
          job: jobActor(role, 'job-r5', [number]),
        });
        expect(response.status, role).toBe(403);
        expect(await response.json(), role).toMatchObject({
          type: expect.stringContaining('transition-owner-only') as unknown,
          reason,
        });
      }
      expect(((await (await send('GET', path)).json()) as ItemDto).version).toBe(1);
      expect((await send('PATCH', path, body, { ifMatch: '"1"' })).status).toBe(200);
    },
  );
});

// R2 over HTTP: a reviewer role never writes state that reads as a verdict.
describe('R2: reviewer roles never write verdict-like state', () => {
  it.each(['qa:changes-requested', 'review-failed', 'tier-up'])(
    '%s is refused to qa, reviewer and security, and left to the orchestrator',
    async (flag) => {
      const project = await seedTrackerProject();
      const { path, number } = await item(project, { kind: 'feature', status: 'in-progress' });
      for (const role of ['qa', 'reviewer', 'security']) {
        const response = await send(
          'PATCH',
          path,
          { addLabels: [flag] },
          { ifMatch: '"1"', job: jobActor(role, 'job-r2', [number]) },
        );
        expect(response.status, role).toBe(403);
        expect(await slugOf(response), role).toBe('transition-role');
      }
      const orchestrator = await send(
        'PATCH',
        path,
        { addLabels: [flag] },
        { ifMatch: '"1"', job: jobActor('orchestrator') },
      );
      expect(orchestrator.status).toBe(200);
    },
  );

  it('gives no reviewer role an owner decision, a request answer or a sprint', async () => {
    const project = await seedTrackerProject();
    const { path } = await item(project);
    const ask = await seedAsk(path);
    for (const role of ['qa', 'reviewer', 'security']) {
      const job = jobActor(role);
      expect(
        await slugOf(
          await send('POST', `${path}/decisions`, { command: 'approve', askId: ask.id, via: 'web' }, { job }),
        ),
      ).toBe('owner-only');
      expect(await slugOf(await send('POST', `${P}/${project.slug}/sprints`, {}, { job }))).toBe(
        'sprint-role',
      );
      expect(
        await slugOf(await send('POST', `${path}/queue`, { move: 'first' }, { job, ifMatch: '"1"' })),
      ).toBe('queue-role');
    }
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });
});

describe('a status-moving role and the items it holds', () => {
  it.each(STATUS_MOVERS)('%s moving an item it does not hold gets 403 item-not-held', async (role) => {
    const project = await seedTrackerProject();
    const held = await item(project, { kind: 'feature', status: 'approved' });
    const other = await item(project, { kind: 'feature', status: 'approved' });
    const response = await send(
      'PATCH',
      other.path,
      { status: 'in-progress' },
      { ifMatch: '"1"', job: jobActor(role, 'job-h', [held.number]) },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ reason: 'item-not-held' });
  });

  it('records the move under the job’s role and job id', async () => {
    const project = await seedTrackerProject();
    const { path, number } = await item(project, { kind: 'feature', status: 'approved' });
    expect(
      (
        await send(
          'PATCH',
          path,
          { status: 'in-progress' },
          { ifMatch: '"1"', job: jobActor('dev', 'job-dev-42', [number]) },
        )
      ).status,
    ).toBe(200);
    const events = (await (await send('GET', `${path}/events`)).json()) as {
      events: { kind: string; actor: unknown }[];
    };
    expect(events.events.at(-1)).toMatchObject({ kind: 'status', actor: { kind: 'job', name: 'dev' } });
  });
});

// #452: the owner's scope approval is not one edge. An item leaves `proposed` and reaches `approved` only by the
// owner or an owner decision's effect, so no detour (`proposed → blocked → approved`, a dev moving a held proposed
// item straight to work) skips it. Closing a proposed item as not planned or duplicate stays a job's to make.
describe('#452: no job skips the owner’s approval', () => {
  const NOT_PROPOSED = ITEM_STATUSES.filter((status) => status !== 'proposed');
  const BEFORE_APPROVED = ITEM_STATUSES.filter((status) => status !== 'approved');

  /** An item in `status`, seeded by the owner: its path, number and current version. */
  async function itemIn(
    project: SeededProject,
    status: ItemStatus,
  ): Promise<{ path: string; number: number; version: number }> {
    const seeded = await item(project, { kind: 'feature', status: status === 'done' ? 'qa' : status });
    if (status !== 'done') {
      return { ...seeded, version: 1 };
    }
    const closing = await send('PATCH', seeded.path, { status: 'done' }, { ifMatch: '"1"' });
    if (closing.status !== 200) {
      throw new Error(`seeding a done item answered ${String(closing.status)}`);
    }
    return { ...seeded, version: ((await closing.json()) as ItemDto).version };
  }

  async function expectOwnerOnly(response: Response, label: string): Promise<void> {
    expect(response.status, label).toBe(403);
    expect(await slugOf(response), label).toBe('transition-owner-only');
  }

  const leaving = JOB_ROLES.flatMap((role) => NOT_PROPOSED.map((status) => [role, status] as const));
  it.each(leaving)('%s moving a held proposed item to %s gets 403, writing nothing', async (role, status) => {
    const project = await seedTrackerProject();
    const { path, number } = await itemIn(project, 'proposed');
    const before = await snapshot(project.slug);
    await expectOwnerOnly(
      await send('PATCH', path, { status }, { ifMatch: '"1"', job: jobActor(role, `job-${role}`, [number]) }),
      `${role}: proposed → ${status}`,
    );
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
  });

  const reaching = JOB_ROLES.flatMap((role) => BEFORE_APPROVED.map((status) => [role, status] as const));
  it.each(reaching)(
    '%s moving a held %s item to approved gets 403, writing nothing',
    async (role, status) => {
      const project = await seedTrackerProject();
      const { path, number, version } = await itemIn(project, status);
      const before = await snapshot(project.slug);
      await expectOwnerOnly(
        await send(
          'PATCH',
          path,
          { status: 'approved' },
          { ifMatch: `"${String(version)}"`, job: jobActor(role, `job-${role}`, [number]) },
        ),
        `${role}: ${status} → approved`,
      );
      expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    },
  );

  // A new item is the same decision: created past `proposed`, it would be workable without the owner.
  const creating = JOB_ROLES.flatMap((role) =>
    NOT_PROPOSED.filter((status) => status !== 'done').map((status) => [role, status] as const),
  );
  it.each(creating)('%s creating an item as %s gets 403, writing nothing', async (role, status) => {
    const project = await seedTrackerProject();
    const before = await snapshot(project.slug);
    await expectOwnerOnly(
      await send(
        'POST',
        `${P}/${project.slug}/items`,
        { title: 'New', kind: 'feature', status },
        { job: jobActor(role) },
      ),
      `${role}: new item as ${status}`,
    );
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
  });

  it.each(['not-planned', 'duplicate'])(
    'leaves closing a proposed item as %s to the editing roles',
    async (closedReason) => {
      const project = await seedTrackerProject();
      for (const role of EDITORS) {
        const { path } = await itemIn(project, 'proposed');
        const response = await send(
          'PATCH',
          path,
          { state: 'closed', closedReason },
          { ifMatch: '"1"', job: jobActor(role) },
        );
        expect(response.status, role).toBe(200);
        expect(await response.json(), role).toMatchObject({ status: 'proposed', closedReason });
      }
    },
  );

  it('keeps the owner’s own path proposed → blocked → approved', async () => {
    const project = await seedTrackerProject();
    const { path } = await itemIn(project, 'proposed');
    expect((await send('PATCH', path, { status: 'blocked' }, { ifMatch: '"1"' })).status).toBe(200);
    const approved = await send('PATCH', path, { status: 'approved' }, { ifMatch: '"2"' });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: 'approved' });
  });

  it('keeps the owner decision’s effect: approve moves a proposed item to approved', async () => {
    const project = await seedTrackerProject();
    const { path } = await item(project);
    const ask = await seedAsk(path);
    expect(
      (await send('POST', `${path}/decisions`, { command: 'approve', askId: ask.id, via: 'web' })).status,
    ).toBe(201);
    expect(((await (await send('GET', path)).json()) as ItemDto).status).toBe('approved');
  });

  it('lets a holding dev take a blocked item back to work', async () => {
    const project = await seedTrackerProject();
    const { path, number } = await itemIn(project, 'blocked');
    const response = await send(
      'PATCH',
      path,
      { status: 'in-progress' },
      { ifMatch: '"1"', job: jobActor('dev', 'job-dev', [number]) },
    );
    expect(response.status).toBe(200);
  });

  // #624: reopening is no side door. A proposed item closed as not planned is still proposed; reopened into any
  // other status it would leave `proposed` without the owner.
  it.each(NOT_PROPOSED.filter((status) => status !== 'done'))(
    'refuses every job reopening a closed proposed item as %s, writing nothing',
    async (status) => {
      const project = await seedTrackerProject();
      const { path, number } = await itemIn(project, 'proposed');
      const closing = await send(
        'PATCH',
        path,
        { state: 'closed', closedReason: 'not-planned' },
        { ifMatch: '"1"' },
      );
      expect(closing.status).toBe(200);
      const before = await snapshot(project.slug);
      for (const role of JOB_ROLES) {
        await expectOwnerOnly(
          await send(
            'PATCH',
            path,
            { state: 'open', status },
            { ifMatch: '"2"', job: jobActor(role, `job-${role}`, [number]) },
          ),
          `${role}: closed proposed → ${status}`,
        );
      }
      expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    },
  );
});

// #624 (SECURITY on product-team-plugin#28): the plugin's `backlog label` leaves owner-only labels to the server.
// `design:approved` and every `owner:*` label of the builtin set are refused to every job role — added, removed, or
// set on a new item — and stay the owner's to change.
describe('#624: no job sets or clears an owner-only label', () => {
  const OWNER_ONLY_LABELS = [
    'design:approved',
    ...LABELS_SEED.map((label) => label.name).filter((name) => name.startsWith('owner:')),
  ];

  it('covers design:approved and each owner decision category', () => {
    expect(OWNER_ONLY_LABELS).toEqual(
      expect.arrayContaining([
        'design:approved',
        'owner:money',
        'owner:scope',
        'owner:release',
        'owner:access',
        'owner:legal',
        'owner:design',
      ]),
    );
  });

  const reasonOf = (label: string): string =>
    label === 'design:approved' ? 'design-approved' : 'owner-flag';

  async function expectRefused(response: Response, label: string, reason: string): Promise<void> {
    expect(response.status, label).toBe(403);
    expect(await response.json(), label).toMatchObject({
      type: expect.stringContaining('transition-owner-only') as unknown,
      reason,
    });
  }

  it.each(OWNER_ONLY_LABELS)('adding %s is 403 to every role on an item it holds', async (label) => {
    const project = await seedTrackerProject();
    const { path, number } = await item(project, { kind: 'feature', status: 'approved' });
    const before = await snapshot(project.slug);
    for (const role of JOB_ROLES) {
      await expectRefused(
        await send(
          'PATCH',
          path,
          { addLabels: [label] },
          { ifMatch: '"1"', job: jobActor(role, `job-${role}`, [number]) },
        ),
        `${role} +${label}`,
        reasonOf(label),
      );
    }
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    expect((await send('PATCH', path, { addLabels: [label] }, { ifMatch: '"1"' })).status).toBe(200);
  });

  it.each(OWNER_ONLY_LABELS)('removing %s is 403 to every role on an item it holds', async (label) => {
    const project = await seedTrackerProject();
    const { path, number } = await item(project, { kind: 'feature', status: 'approved', labels: [label] });
    const before = await snapshot(project.slug);
    for (const role of JOB_ROLES) {
      await expectRefused(
        await send(
          'PATCH',
          path,
          { removeLabels: [label] },
          { ifMatch: '"1"', job: jobActor(role, `job-${role}`, [number]) },
        ),
        `${role} -${label}`,
        reasonOf(label),
      );
    }
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    expect((await send('PATCH', path, { removeLabels: [label] }, { ifMatch: '"1"' })).status).toBe(200);
  });

  it.each(OWNER_ONLY_LABELS)('creating an item with %s is 403 to every role', async (label) => {
    const project = await seedTrackerProject();
    const before = await snapshot(project.slug);
    for (const role of JOB_ROLES) {
      await expectRefused(
        await send(
          'POST',
          `${P}/${project.slug}/items`,
          { title: 'New', kind: 'feature', labels: [label] },
          { job: jobActor(role) },
        ),
        `${role} new item with ${label}`,
        reasonOf(label),
      );
    }
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
    const owner = await send('POST', `${P}/${project.slug}/items`, {
      title: 'New',
      kind: 'feature',
      labels: [label],
    });
    expect(owner.status).toBe(201);
  });
});

// Security review of #458: the release decision closes a proposed demo item as `done` without approving it. The
// approval is a recorded fact (`items.approved_at`), so the status alone no longer lets a job reopen it into work.
describe('#452: an item the owner closed without approving stays out of work', () => {
  /** The repro: a pm flags a proposed item `team:demo`, the owner answers the release; the item is now done. */
  async function released(
    project: SeededProject,
  ): Promise<{ path: string; number: number; version: number }> {
    const { path, number } = await item(project, { kind: 'chore' });
    const flagging = await send(
      'PATCH',
      path,
      { addLabels: ['team:demo'] },
      { ifMatch: '"1"', job: jobActor('pm') },
    );
    expect(flagging.status).toBe(200);
    const decision = await send('POST', `${path}/decisions`, {
      command: 'no-go',
      text: 'Not now',
      via: 'web',
    });
    expect(decision.status).toBe(201);
    const closed = (await (await send('GET', path)).json()) as ItemDto;
    expect(closed).toMatchObject({ status: 'done', closedReason: 'done' });
    return { path, number, version: closed.version };
  }

  async function expectRefused(response: Response, reason: string, label: string): Promise<void> {
    expect(response.status, label).toBe(403);
    expect(await response.json(), label).toMatchObject({
      type: expect.stringContaining('transition-owner-only') as unknown,
      reason,
    });
  }

  const reopening = JOB_ROLES.flatMap((role) =>
    (['in-progress', 'qa', 'blocked', 'approved'] as const).map((status) => [role, status] as const),
  );
  it.each(reopening)('%s moving the released item to %s gets 403, writing nothing', async (role, status) => {
    const project = await seedTrackerProject();
    const { path, number, version } = await released(project);
    const before = await snapshot(project.slug);
    await expectRefused(
      await send(
        'PATCH',
        path,
        { status },
        { ifMatch: `"${String(version)}"`, job: jobActor(role, `job-${role}`, [number]) },
      ),
      status === 'approved' ? 'approve' : 'not-approved',
      `${role}: done → ${status}`,
    );
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
  });

  it.each(JOB_ROLES)('%s removing team:demo from the closed item gets 403, writing nothing', async (role) => {
    const project = await seedTrackerProject();
    const { path, number, version } = await released(project);
    const before = await snapshot(project.slug);
    await expectRefused(
      await send(
        'PATCH',
        path,
        { removeLabels: ['team:demo'] },
        { ifMatch: `"${String(version)}"`, job: jobActor(role, `job-${role}`, [number]) },
      ),
      'demo-flag',
      `${role}: remove team:demo`,
    );
    expect(await snapshot(project.slug), 'a refusal writes nothing').toEqual(before);
  });

  it('lets the owner reopen the released item into work, which records the approval', async () => {
    const project = await seedTrackerProject();
    const { path, number, version } = await released(project);
    const owner = await send('PATCH', path, { status: 'in-progress' }, { ifMatch: `"${String(version)}"` });
    expect(owner.status).toBe(200);
    const dev = await send(
      'PATCH',
      path,
      { status: 'qa' },
      { ifMatch: `"${String(version + 1)}"`, job: jobActor('dev', 'job-dev', [number]) },
    );
    expect(dev.status).toBe(200);
  });

  // An approved item that was closed is reopened by the same roles as before #452.
  it.each(JOB_ROLES)('%s reopening an approved, done item into work is judged as before', async (role) => {
    const project = await seedTrackerProject();
    const { path, number } = await item(project, { kind: 'feature', status: 'qa' });
    expect((await send('PATCH', path, { status: 'done' }, { ifMatch: '"1"' })).status).toBe(200);
    const response = await send(
      'PATCH',
      path,
      { status: 'in-progress' },
      { ifMatch: '"2"', job: jobActor(role, `job-${role}`, [number]) },
    );
    if (EDITORS.includes(role) || STATUS_MOVERS.includes(role)) {
      expect(response.status, role).toBe(200);
      expect(await response.json(), role).toMatchObject({ status: 'in-progress', state: 'open' });
    } else {
      expect(response.status, role).toBe(403);
      expect(await slugOf(response), role).toBe('transition-role');
    }
  });
});
