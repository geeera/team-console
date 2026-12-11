import { Hono } from 'hono';
import {
  checkDecisionLogQuery,
  decisionLogCursorText,
  type DecisionLogCursor,
  type DecisionLogListDto,
  type DecisionLogQuery,
} from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { DecisionLogRepo, type ProjectRow } from '@worker/db';
import { ftsQueryOf, isMemberVisibleKind, type DecisionViewerScope } from '@worker/decision-log';
import { decisionLogEntryDtoOf } from '../decision-log/entry-dto';
import type { ApiEnv } from '../env';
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
    });
}
