import { Hono } from 'hono';
import {
  DECISION_LOG_EPICS_MAX,
  checkDecisionLogQuery,
  checkSupersedeDecisionInput,
  decisionLogCursorText,
  isValidSlug,
  type DecisionLinkInvalidReason,
  type DecisionLogEpicDto,
  type DecisionLogEpicsDto,
  type DecisionLogLinkDto,
  type DecisionLogListDto,
  type DecisionLogQuery,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { DecisionLogRepo, type DecisionLogLinkRecord, type ProjectRow } from '@worker/db';
import { ftsQueryOf, isMemberVisibleKind, type DecisionViewerScope } from '@worker/decision-log';
import { decisionLogEntryDtoOf } from '../decision-log/entry-dto';
import { actingOwnerUserIdOf } from '../auth/acting-owner';
import { userOrOwnerMiddleware } from '../auth/owner-only.middleware';
import { auditActorOf } from '../auth/scope';
import type { ApiEnv } from '../env';
import { trackerWriteOf } from '../tracker/idempotency';
import {
  canManageProject,
  ownsAccount,
  projectNotFound,
  scopedAccountIdsOf,
  scopedProjectsOf,
} from '../projects/lookup';

type Context = WorkerContext<ApiEnv>;

/** An entry id in the path: a positive SQLite rowid that a JavaScript number holds exactly. */
const ENTRY_ID = /^[1-9][0-9]{0,15}$/;

/** The id in the path, or `null` when it is no decision id (a 16-digit id past 2^53 would round to a neighbour). */
function entryIdOf(raw: string): number | null {
  const id = ENTRY_ID.test(raw) ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(id) ? id : null;
}

function queryInvalid(c: Context, field: string, detail: string): Response {
  c.get('logger').info('decision log query refused', { field });
  return problem(c, {
    type: 'query-invalid',
    title: 'Invalid request',
    status: 422,
    detail,
    extensions: { field },
  });
}

function decisionNotFound(c: Context): Response {
  return problem(c, { type: 'decision-not-found', title: 'Decision not found', status: 404 });
}

function ownerOnlyKind(c: Context): Response {
  c.get('logger').warn('decision log read refused', { reason: 'account-owner-only' });
  return problem(c, {
    type: 'account-owner-only',
    title: 'Forbidden',
    status: 403,
    detail: 'Only an owner of the account sees decisions of this kind',
  });
}

function linkInvalid(c: Context, reason: DecisionLinkInvalidReason): Response {
  c.get('logger').info('decision link refused', { reason });
  return problem(c, {
    type: 'decision-link-invalid',
    title: 'Invalid request',
    status: 422,
    detail: 'Only a later decision of the same project can replace this one',
    extensions: { field: 'supersededBy', reason },
  });
}

function linkDtoOf(link: DecisionLogLinkRecord): DecisionLogLinkDto {
  return {
    id: link.id,
    decisionId: link.decisionId,
    supersededBy: link.supersededBy,
    reason: link.reason,
    linkedAt: link.linkedAt,
  };
}

/**
 * The caller's accounts split by role, from the identity alone (`scopeOf`): what it owns it reads whole, where it is
 * a member it reads scope and design. A job or a runner never gets here (route-scope rule `projects`).
 */
function viewerOf(c: Context): DecisionViewerScope {
  const accountIds = scopedAccountIdsOf(c);
  const ownedAccountIds = accountIds.filter((accountId) => ownsAccount(c, accountId));
  return {
    ownedAccountIds,
    memberAccountIds: accountIds.filter((accountId) => !ownedAccountIds.includes(accountId)),
  };
}

const EMPTY_PAGE: DecisionLogListDto = { decisions: [], next: null, prev: null, total: 0 };

/**
 * The project of `?project=` in the caller's scope, archived ones included (#1445, owner decision: a decision log is
 * history, so an archived project's decisions stay readable everywhere). Another account's slug and a missing one are
 * the same `null`, as `findProject` answers them.
 */
async function logProjectOf(c: Context, slug: string): Promise<ProjectRow | null> {
  const projects = await scopedProjectsOf(c, 'all');
  return projects.find((project) => project.slug === slug) ?? null;
}

async function listOf(c: Context, query: DecisionLogQuery): Promise<DecisionLogListDto | Response> {
  const viewer = viewerOf(c);
  const repo = new DecisionLogRepo(c.env.DB);
  let after = query.after;
  let focusedFirst = false;
  if (query.focus !== null) {
    // Hidden or missing: the same 404 as `GET /decisions/:id`.
    const focused = await repo.findVisible(query.focus, viewer);
    if (focused === null) {
      return decisionNotFound(c);
    }
    // The first page when it holds the entry; else a page starting at it, with `prev` for the newer ones.
    if ((await repo.newerCount(viewer, focused, query.limit)) >= query.limit) {
      after = { decidedAt: focused.decidedAt, id: focused.id + 1 };
      focusedFirst = true;
    }
  }
  let project: ProjectRow | null = null;
  if (query.project !== null) {
    project = await logProjectOf(c, query.project);
    if (project === null) {
      return projectNotFound(c);
    }
  }
  // Filtering on a kind the caller can never see is refused rather than answered empty: the UI offers it to owners
  // only. An entry with no kind (`none`) is the owner's alone too.
  if (query.kind !== null && (query.kind === 'none' || !isMemberVisibleKind(query.kind))) {
    const owns = project === null ? viewer.ownedAccountIds.length > 0 : canManageProject(c, project);
    if (!owns) {
      return ownerOnlyKind(c);
    }
  }
  let match: string | null = null;
  if (query.q !== null) {
    const fts = ftsQueryOf(query.q);
    switch (fts.kind) {
      case 'too-long':
        return queryInvalid(c, 'q', 'q is too long');
      case 'too-many-terms':
        return queryInvalid(c, 'q', 'q has too many words');
      case 'none':
        // Something was typed but nothing in it is a word (`"`, `*`): it matches no entry.
        return EMPTY_PAGE;
      case 'match':
        match = fts.query;
        break;
    }
  }
  const filter = {
    viewer,
    project: project === null ? null : project.slug,
    epic: query.epic,
    item: query.item,
    kind: query.kind,
    match,
    after,
    before: query.before,
    limit: query.limit,
  };
  const [rows, total] = await Promise.all([repo.page(filter), repo.count(filter)]);
  const more = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  const links = await repo.linksOf(
    page.map((row) => row.id),
    viewer,
  );
  const first = page[0];
  const last = page.at(-1);
  const cursorOf = (row: { readonly decidedAt: string; readonly id: number }): string =>
    decisionLogCursorText({ decidedAt: row.decidedAt, id: row.id });
  // A `before` page reads upwards, so its extra row says whether newer entries remain; whether older ones do is one
  // more row below its last entry under the same filters (its position may be hidden now, or the cursor reused).
  const newerRemain = query.before !== null ? more : focusedFirst;
  const olderRemain =
    query.before !== null
      ? last !== undefined &&
        (
          await repo.page({
            ...filter,
            before: null,
            after: { decidedAt: last.decidedAt, id: last.id },
            limit: 0,
          })
        ).length > 0
      : more;
  return {
    decisions: page.map((row) => decisionLogEntryDtoOf(row, links)),
    next: olderRemain && last !== undefined ? cursorOf(last) : null,
    prev: newerRemain && first !== undefined ? cursorOf(first) : null,
    total,
  };
}

/**
 * `GET /api/v1/decisions/epics[?project=]` (#1445): the epic filter's choices from D1 alone, grouped by project. The
 * same visibility as the list, so a member never learns an epic only owner-kind entries name; `project` through the
 * caller's scope, archived projects included (the log is history), another account's slug the same 404.
 */
async function epicsOf(c: Context): Promise<DecisionLogEpicsDto | Response> {
  const params = new URL(c.req.url).searchParams;
  const unknown = [...params.keys()].find((name) => name !== 'project');
  if (unknown !== undefined) {
    return queryInvalid(c, unknown, `${unknown} is not a parameter of this read`);
  }
  const slug = params.getAll('project');
  if (slug.length > 1 || (slug[0] !== undefined && !isValidSlug(slug[0]))) {
    return queryInvalid(c, 'project', 'project must be one project slug');
  }
  let project: ProjectRow | null = null;
  if (slug[0] !== undefined) {
    project = await logProjectOf(c, slug[0]);
    if (project === null) {
      return projectNotFound(c);
    }
  }
  const rows = await new DecisionLogRepo(c.env.DB).epicsOf(
    viewerOf(c),
    project === null ? null : project.slug,
    DECISION_LOG_EPICS_MAX + 1,
  );
  const groups = new Map<string, DecisionLogEpicDto[]>();
  for (const row of rows.slice(0, DECISION_LOG_EPICS_MAX)) {
    const epics = groups.get(row.projectSlug) ?? [];
    epics.push({ number: row.number, key: row.key, title: row.title });
    groups.set(row.projectSlug, epics);
  }
  return {
    projects: [...groups].map(([group, epics]) => ({ project: group, epics })),
    truncated: rows.length > DECISION_LOG_EPICS_MAX,
  };
}

/**
 * `GET /api/v1/decisions` and `GET /api/v1/decisions/:id` (#1327 slice 2): the decision log across the caller's
 * projects, newest first, with filters, a Russian and English word-form search and keyset paging. Route-scope rule
 * `projects`: an account identity only, never a job or a runner. Visibility (#1327 Q2 a) is a term of the one SQL
 * read, per account: an owner reads every entry of the accounts it owns, a member scope and design entries of its
 * accounts, nobody another account's. A hidden entry by id is the same 404 as a missing one.
 */
export function createDecisionLogRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/', async (c) => {
      const check = checkDecisionLogQuery(new URL(c.req.url).searchParams);
      if (!check.ok) {
        return queryInvalid(c, check.field, check.detail);
      }
      const list = await listOf(c, check.value);
      if (list instanceof Response) {
        return list;
      }
      c.header('Cache-Control', 'no-store');
      return c.json(list);
    })
    .get('/epics', async (c) => {
      const epics = await epicsOf(c);
      if (epics instanceof Response) {
        return epics;
      }
      c.header('Cache-Control', 'no-store');
      return c.json(epics);
    })
    .get('/:id', async (c) => {
      const id = entryIdOf(c.req.param('id'));
      if (id === null) {
        return queryInvalid(c, 'id', 'id must be a decision id');
      }
      const unknown = [...new URL(c.req.url).searchParams.keys()][0];
      if (unknown !== undefined) {
        return queryInvalid(c, unknown, `${unknown} is not a parameter of this read`);
      }
      const viewer = viewerOf(c);
      const repo = new DecisionLogRepo(c.env.DB);
      const row = await repo.findVisible(id, viewer);
      if (row === null) {
        return decisionNotFound(c);
      }
      const links = await repo.linksOf([row.id], viewer);
      c.header('Cache-Control', 'no-store');
      return c.json(decisionLogEntryDtoOf(row, links));
    })
    .post('/:id/supersede', userOrOwnerMiddleware, async (c) => supersede(c));
}

/**
 * `POST /api/v1/decisions/:id/supersede {supersededBy, reason?}` (#1327 S5, AC6): the owner marks entry `:id`
 * «Заменено» by a later entry of the same project. Both entries stay as they are: the mark is a new append-only link
 * row with its `decision.superseded` audit row, and nothing here updates or deletes a `decision_log` row.
 *
 * Owner of the entry's account only: a member who sees the entry gets 403 `account-owner-only`; the service identity
 * is refused by `userOrOwnerMiddleware`, a job by the route scope, a runner by the auth seam. An entry the caller cannot
 * see, on either side, is the same 404 as a missing one. One replacement per entry (409 `decision-link-exists`, with
 * the existing one); the same `Idempotency-Key` replays the first answer (200) and is refused on another request.
 */
async function supersede(c: Context): Promise<Response> {
  const id = entryIdOf(c.req.param('id') ?? '');
  if (id === null) {
    return queryInvalid(c, 'id', 'id must be a decision id');
  }
  const write = await trackerWriteOf(c);
  if (write instanceof Response) {
    return write;
  }
  const input = checkSupersedeDecisionInput(write.body);
  if (!input.ok) {
    return queryInvalid(c, input.field, input.detail);
  }
  const { supersededBy, reason } = input.value;
  const repo = new DecisionLogRepo(c.env.DB);
  const viewer = viewerOf(c);
  const earlier = await repo.findVisible(id, viewer);
  if (earlier === null) {
    return decisionNotFound(c);
  }
  if (!ownsAccount(c, earlier.accountId)) {
    c.get('logger').warn('decision link refused', { reason: 'account-owner-only' });
    return problem(c, {
      type: 'account-owner-only',
      title: 'Forbidden',
      status: 403,
      detail: 'Only an owner of the account can mark a decision as replaced',
    });
  }
  // After the ownership check (#1445): a former owner never reads back a link it made, even under its own key.
  const replay = await replayOf(c, repo, write.claimKey, id, supersededBy);
  if (replay !== null) {
    return replay;
  }
  if (supersededBy === id) {
    return linkInvalid(c, 'self');
  }
  const later = await repo.findVisible(supersededBy, viewer);
  if (later === null) {
    return decisionNotFound(c);
  }
  if (later.accountId !== earlier.accountId) {
    return linkInvalid(c, 'other-account');
  }
  if (later.projectSlug !== earlier.projectSlug) {
    return linkInvalid(c, 'other-project');
  }
  // Strictly later (UX §7.1; 0069's trigger holds the same). A date that does not parse never counts as later.
  const laterAt = Date.parse(later.decidedAt);
  const earlierAt = Date.parse(earlier.decidedAt);
  if (!Number.isFinite(laterAt) || !Number.isFinite(earlierAt) || laterAt <= earlierAt) {
    return linkInvalid(c, 'not-later');
  }
  const existing = await repo.replacementOf(id);
  if (existing !== null) {
    return linkExists(c, repo, existing);
  }
  const linkedBy = await actingOwnerUserIdOf(c, earlier.accountId);
  if (linkedBy === null) {
    return problem(c, {
      type: 'decision-link-unattributed',
      title: 'Conflict',
      status: 409,
      detail: 'The account has no owner on record to record the mark under',
    });
  }
  const now = new Date().toISOString();
  const actor = auditActorOf(c.get('identity'));
  const outcome = await repo.supersede(
    {
      accountId: earlier.accountId,
      decisionId: id,
      supersededBy,
      reason,
      linkedBy,
      linkedAt: now,
      idempotencyKey: write.claimKey,
    },
    {
      accountId: earlier.accountId,
      at: now,
      actorKind: actor.kind,
      actor: actor.actor,
      kind: 'decision.superseded',
      target: String(id),
      details: { decisionId: id, supersededBy },
      ipCountry: c.req.header('CF-IPCountry') ?? null,
    },
  );
  switch (outcome.kind) {
    case 'linked':
      c.get('logger').info('decision superseded', { decisionId: id, supersededBy, linkId: outcome.link.id });
      return c.json(linkDtoOf(outcome.link), 201);
    case 'already-superseded':
    case 'exists': {
      // Lost a race: the same key's first write (a replay) or another mark on this entry.
      const raced = await replayOf(c, repo, write.claimKey, id, supersededBy);
      if (raced !== null) {
        return raced;
      }
      const winner = await repo.replacementOf(id);
      return winner === null ? idempotencyKeyReused(c) : linkExists(c, repo, winner);
    }
  }
}

/** The first answer again for a key already used on this very mark; 422 for the key on another mark; else `null`. */
async function replayOf(
  c: Context,
  repo: DecisionLogRepo,
  key: string,
  id: number,
  supersededBy: number,
): Promise<Response | null> {
  const link = await repo.linkByKey(key);
  if (link === null) {
    return null;
  }
  if (link.decisionId !== id || link.supersededBy !== supersededBy) {
    return idempotencyKeyReused(c);
  }
  return c.json(linkDtoOf(link), 200);
}

function idempotencyKeyReused(c: Context): Response {
  return problem(c, {
    type: 'idempotency-key-reused',
    title: 'Idempotency-Key already used',
    status: 422,
    detail: 'This key was used for a different request; send a new key',
  });
}

/** 409 with the entry's replacement, so the sheet can link to it («Это решение уже отмечено…»). */
async function linkExists(c: Context, repo: DecisionLogRepo, link: DecisionLogLinkRecord): Promise<Response> {
  const replacement = await repo.find(link.supersededBy);
  c.get('logger').info('decision link refused', { reason: 'decision-link-exists' });
  return problem(c, {
    type: 'decision-link-exists',
    title: 'Conflict',
    status: 409,
    detail: 'This decision is already marked as replaced',
    // Flat: a problem's extensions are scalars. The owner sees every entry of the account, so naming it leaks nothing.
    extensions: {
      supersededBy: replacement?.id ?? null,
      supersededByDecidedAt: replacement?.decidedAt ?? null,
    },
  });
}
