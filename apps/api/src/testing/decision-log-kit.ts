import { env } from 'cloudflare:test';
import type { DecisionLogListDto, OwnerCategory } from '@shared/contracts';
import { DecisionLogRepo } from '@worker/db';
import { entryOfPlainAnswer } from '@worker/decision-log';
import {
  seedAccount,
  seedAccountProject,
  seedMembership,
  seedSession,
  seedUser,
  sendAsSession,
  type SeededAccount,
} from './session-kit';

let comments = 0;

export interface SeededDecision {
  readonly kind?: OwnerCategory | null;
  readonly ownerSaid?: string;
  readonly text?: string;
  readonly title?: string;
  readonly number?: number;
  readonly decidedAt?: string;
  /** `null`: a writer that bound no user (an unverified entry). */
  readonly userId?: string | null;
}

/**
 * One GitHub-mode entry through the real writer (`entryOfPlainAnswer` + `DecisionLogRepo.append`), so its search text
 * is the one production computes. `kind` becomes the `owner:<kind>` label; `null` (the default) leaves the entry
 * kindless, the owner's only.
 */
export async function seedDecision(
  account: SeededAccount,
  slug: string,
  decision: SeededDecision = {},
): Promise<number> {
  comments += 1;
  const commentId = 900_000 + comments;
  const number = decision.number ?? 7;
  const issueTitle = decision.title ?? 'Storage';
  const entry = entryOfPlainAnswer(
    {
      command: 'approve',
      text: decision.text ?? '',
      ownerSaid: decision.ownerSaid ?? 'Берём',
      via: 'web',
      revision: null,
    },
    {
      accountId: account.id,
      projectSlug: slug,
      comment: {
        id: commentId,
        url: `https://github.com/acme/${slug}/issues/${String(number)}#issuecomment-${String(commentId)}`,
        createdAt: decision.decidedAt ?? '2026-12-01T10:00:00Z',
      },
      issue: {
        number,
        title: issueTitle,
        url: `https://github.com/acme/${slug}/issues/${String(number)}`,
        labels: decision.kind === undefined || decision.kind === null ? [] : [`owner:${decision.kind}`],
      },
      decidedBy: {
        kind: 'owner',
        login: 'acme-owner',
        userId: decision.userId === undefined ? '4242' : decision.userId,
      },
    },
  );
  const repo = new DecisionLogRepo(env.DB);
  const outcome = await repo.append(entry, '2026-12-01T10:00:00.000Z');
  const row = await repo.findByComment(slug, commentId);
  if (outcome !== 'appended' || row === null) {
    throw new Error(`seeding a decision answered ${outcome}`);
  }
  return row.id;
}

/** The epic's one-time fill (0068 lets it through once, from NULL), as the backfill writes it. */
export async function setEpic(id: number, epic: number): Promise<void> {
  await env.DB.prepare('UPDATE decision_log SET epic_number = ?2, epic_checked_at = ?3 WHERE id = ?1')
    .bind(id, epic, '2026-12-01T11:00:00.000Z')
    .run();
}

/** A «Заменено» link as slice 5's writer will store it (`decision_log_links`, same account, later replaces earlier). */
export async function seedLink(
  world: DecisionWorld,
  decisionId: number,
  supersededBy: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO decision_log_links (account_id, decision_id, superseded_by, reason, linked_by, linked_at)
     VALUES (?1, ?2, ?3, '', ?4, '2026-12-09T10:00:00.000Z')`,
  )
    .bind(world.account.id, decisionId, supersededBy, world.ownerId)
    .run();
}

export interface Caller {
  readonly cookie: string;
}

export interface DecisionWorld {
  readonly account: SeededAccount;
  readonly slug: string;
  readonly owner: Caller;
  readonly ownerId: string;
  readonly member: Caller;
}

/** An account with an owner, an invited member and one project. */
export async function decisionWorld(): Promise<DecisionWorld> {
  const account = await seedAccount('Acme');
  const ownerId = await seedUser('owner');
  const memberId = await seedUser('member');
  await seedMembership(account.id, ownerId, 'owner');
  await seedMembership(account.id, memberId, 'member');
  const { slug } = await seedAccountProject(account);
  return {
    account,
    slug,
    owner: { cookie: await seedSession(ownerId) },
    ownerId,
    member: { cookie: await seedSession(memberId) },
  };
}

export function decisionsAs(caller: Caller, query = ''): Promise<Response> {
  return sendAsSession(caller, 'GET', `/api/v1/decisions${query}`);
}

export async function listAs(caller: Caller, query = ''): Promise<DecisionLogListDto> {
  const response = await decisionsAs(caller, query);
  if (response.status !== 200) {
    throw new Error(`listing decisions answered ${String(response.status)}: ${await response.text()}`);
  }
  return (await response.json()) as DecisionLogListDto;
}

export async function idsAs(caller: Caller, query = ''): Promise<number[]> {
  return (await listAs(caller, query)).decisions.map((entry) => entry.id);
}
