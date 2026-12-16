import { env } from 'cloudflare:test';
import { createLogger } from '@worker/core';
import { DecisionLogRepo, OwnerDecisionsRepo } from '@worker/db';
import type { ApiEnv } from '../env';
import { ApiGitHub } from '../github';
import { json, stubGitHub } from '../testing/github-kit';
import { seedAsk, seedItem, seedTrackerProject, type SeededProject } from '../testing/tracker-kit';
import { DECISION_LOG_BACKFILL_MAX, sweepDecisionLog } from './sweep';

// #1327 slice 1: the Cron copies console-tracker decisions written before 0068 into the log, once each.

const NOW = new Date('2026-12-11T10:00:00.000Z');

/** A tracker decision written as before 0068: straight to owner_decisions, with no log entry. */
async function seedUnlogged(project: SeededProject, key: string, askCategory?: string): Promise<number> {
  const { path } = await seedItem(project, { kind: 'question' });
  const ask = askCategory === undefined ? null : await seedAsk(path, { category: askCategory });
  const number = Number(path.split('-').at(-1));
  const item = await env.DB.prepare('SELECT id FROM items WHERE project_slug = ?1 AND number = ?2')
    .bind(project.slug, number)
    .first<{ id: number }>();
  if (item === null) {
    throw new Error('seeded item not found');
  }
  const decisions = new OwnerDecisionsRepo(env.DB);
  await env.DB.batch(
    decisions.createStatements(
      project.slug,
      item.id,
      {
        command: 'reject',
        text: 'не сейчас',
        askId: ask?.id ?? null,
        reversesCommentId: null,
        via: 'web',
        idempotencyKey: key,
      },
      { kind: 'owner', name: 'owner', jobId: null },
      '2026-11-30T08:00:00.000Z',
    ),
  );
  const id = (await decisions.findByKey(item.id, key))?.id;
  if (id === undefined) {
    throw new Error('seeded decision not found');
  }
  return id;
}

function sweep(logs: string[] = []): Promise<void> {
  return sweepDecisionLog(
    env as unknown as ApiEnv,
    NOW,
    createLogger({ service: 'test' }, (line) => logs.push(line)),
    // No import is live here: GitHub is never asked.
    new ApiGitHub({ fetch: stubGitHub(() => json(404, { message: 'Not Found' })).fetch }),
  );
}

describe('sweepDecisionLog: the tracker backfill (#1327)', () => {
  it('copies a decision written before the log, once, with the ask category as kind', async () => {
    const project = await seedTrackerProject();
    const id = await seedUnlogged(project, `sweep-${project.slug}`, 'money');
    const logs: string[] = [];
    await sweep(logs);
    await sweep();
    const entry = await new DecisionLogRepo(env.DB).findByOwnerDecision(id);
    expect(entry).toMatchObject({
      source: 'tracker',
      ownerDecisionId: id,
      projectSlug: project.slug,
      itemKey: expect.stringMatching(new RegExp(`^${project.keyPrefix}-\\d+$`)),
      form: 'tracker',
      command: 'reject',
      text: 'не сейчас',
      categories: ['money'],
      kind: 'money',
      decidedByKind: 'owner',
      decidedByUserId: null,
      decidedAt: '2026-11-30T08:00:00.000Z',
      via: 'web',
      recordedAt: NOW.toISOString(),
    });
    const copies = await env.DB.prepare('SELECT count(*) AS n FROM decision_log WHERE owner_decision_id = ?1')
      .bind(id)
      .first();
    expect(copies).toEqual({ n: 1 });
    expect(logs.find((line) => line.includes('decision log backfilled'))).toBeDefined();
    expect(logs.join('\n')).not.toContain('не сейчас');
  });

  it('copies at most one bounded batch per tick; the next tick takes the rest', async () => {
    const project = await seedTrackerProject();
    for (let index = 0; index < DECISION_LOG_BACKFILL_MAX + 2; index += 1) {
      await seedUnlogged(project, `bulk-${project.slug}-${String(index)}`);
    }
    const count = async (): Promise<unknown> =>
      env.DB.prepare('SELECT count(*) AS n FROM decision_log WHERE project_slug = ?1')
        .bind(project.slug)
        .first();
    await sweep();
    const afterOne = ((await count()) as { n: number }).n;
    expect(afterOne).toBeLessThanOrEqual(DECISION_LOG_BACKFILL_MAX);
    await sweep();
    await sweep();
    expect(await count()).toEqual({ n: DECISION_LOG_BACKFILL_MAX + 2 });
  });

  it('reads past a full page of failing decisions in the same tick, so they never hold the rest back (#1445)', async () => {
    const project = await seedTrackerProject();
    const failing = new Set<number>();
    for (let index = 0; index < DECISION_LOG_BACKFILL_MAX; index += 1) {
      failing.add(await seedUnlogged(project, `fail-${project.slug}-${String(index)}`));
    }
    const later = await seedUnlogged(project, `ok-${project.slug}`);
    const append = DecisionLogRepo.prototype.append;
    const spy = vi.spyOn(DecisionLogRepo.prototype, 'append').mockImplementation(async function (
      this: DecisionLogRepo,
      ...args: Parameters<DecisionLogRepo['append']>
    ) {
      const origin = args[0].origin;
      if (
        origin.source === 'tracker' &&
        'id' in origin.ownerDecision &&
        failing.has(origin.ownerDecision.id)
      ) {
        throw new Error('D1_ERROR: boom');
      }
      return append.apply(this, args);
    });
    const logs: string[] = [];
    try {
      await sweep(logs);
    } finally {
      spy.mockRestore();
    }
    expect(await new DecisionLogRepo(env.DB).findByOwnerDecision(later)).not.toBeNull();
    expect(logs.filter((line) => line.includes('decision log backfill failed'))).toHaveLength(
      DECISION_LOG_BACKFILL_MAX,
    );
  });

  it('does nothing when every tracker decision is logged', async () => {
    await sweep();
    const logs: string[] = [];
    await sweep(logs);
    expect(logs).toEqual([]);
  });
});
