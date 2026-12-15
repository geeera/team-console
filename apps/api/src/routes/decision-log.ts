import { Hono } from 'hono';
import {
  checkDecisionLogQuery,
  checkSupersedeDecisionInput,
  decisionLogCursorText,
  type DecisionLinkInvalidReason,
  type DecisionLogCursor,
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
  findProject,
  ownsAccount,
  projectNotFound,
  scopedAccountIdsOf,
} from '../projects/lookup';

type Context = WorkerContext<ApiEnv>;

/** An entry id in the path: a positive SQLite rowid. */
const ENTRY_ID = /^[1-9][0-9]{0,15}$/;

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

const EMPTY_PAGE: DecisionLogListDto = { decisions: [], next: null, total: 0 };

async function listOf(c: Context, query: DecisionLogQuery): Promise<DecisionLogListDto | Response> {
  const viewer = viewerOf(c);
  const repo = new DecisionLogRepo(c.env.DB);
  let after = query.after;
  if (query.focus !== null) {
    // Hidden or missing: the same 404 as `GET /decisions/:id`.
    const focused = await repo.findVisible(query.focus, viewer);
    if (focused === null) {
      return decisionNotFound(c);
    }
    after = await focusCursorOf(repo, viewer, focused, query.limit);
  }
  let project: ProjectRow | null = null;
  if (query.project !== null) {
    project = await findProject(c, query.project);
    if (project === null) {
      return projectNotFound(c);
    }
  }
  // Filtering on a kind the caller can never see is refused rather than answered empty: the UI offers it to owners only.
  if (query.kind !== null && !isMemberVisibleKind(query.kind)) {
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
    limit: query.limit,
  };
  const [rows, total] = await Promise.all([repo.page(filter), repo.count(filter)]);
  const page = rows.slice(0, query.limit);
  const links = await repo.linksOf(
    page.map((row) => row.id),
    viewer,
  );
  const last = page.at(-1);
  return {
    decisions: page.map((row) => decisionLogEntryDtoOf(row, links)),
    next:
      rows.length > query.limit && last !== undefined
        ? decisionLogCursorText({ decidedAt: last.decidedAt, id: last.id })
        : null,
    total,
  };
}

/**
 * Where a focused read starts: the first page when it already holds the entry, otherwise at the entry itself, so the
 * page always holds it. A cursor just past the entry (same instant, id + 1) makes the entry the page's first row.
 */
async function focusCursorOf(
  repo: DecisionLogRepo,
  viewer: DecisionViewerScope,
  focused: { readonly id: number; readonly decidedAt: string },
  limit: number,
): Promise<DecisionLogCursor | null> {
  const first = await repo.page({
    viewer,
    project: null,
    epic: null,
    item: null,
    kind: null,
    match: null,
    after: null,
    limit,
  });
  return first.slice(0, limit).some((row) => row.id === focused.id)
    ? null
    : { decidedAt: focused.decidedAt, id: focused.id + 1 };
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
    .get('/:id', async (c) => {
      const raw = c.req.param('id');
      if (!ENTRY_ID.test(raw)) {
        return queryInvalid(c, 'id', 'id must be a decision id');
      }
      const unknown = [...new URL(c.req.url).searchParams.keys()][0];
      if (unknown !== undefined) {
        return queryInvalid(c, unknown, `${unknown} is not a parameter of this read`);
      }
      const viewer = viewerOf(c);
      const repo = new DecisionLogRepo(c.env.DB);
      const row = await repo.findVisible(Number(raw), viewer);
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
  const raw = c.req.param('id') ?? '';
  if (!ENTRY_ID.test(raw)) {
    return queryInvalid(c, 'id', 'id must be a decision id');
  }
  const id = Number(raw);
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
  const replay = await replayOf(c, repo, write.claimKey, id, supersededBy);
  if (replay !== null) {
    return replay;
  }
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
  // 0068 admits an equal instant; the log's rule is strictly later (UX §7.1).
  if (Date.parse(later.decidedAt) <= Date.parse(earlier.decidedAt)) {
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
