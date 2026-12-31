import {
  RUNNER_ONLINE_WINDOW_SECONDS,
  RUNNER_POLICY_OFFLINE_DEFAULT_SECONDS,
  isJobKind,
  type JobKind,
} from '@shared/contracts';
import { runnerEligibleSql } from '../team-config/access-source';

/** The runner `runnerId` refused jobs of `kind` since it last started (both SQL expressions). */
export const runnerRefusesKindSql = (runnerId: string, kind: string): string =>
  `EXISTS (SELECT 1 FROM runner_refused_kinds rk WHERE rk.runner_id = ${runnerId} AND rk.kind = ${kind})`;

/**
 * `runner_refused_kinds` (#1734, migration 0086): the kinds a runner's release does not run, as its own `kind-not-run`
 * refusals say, the only place a runner says so. The only writer; the claim reads it through `runnerRefusesKindSql`.
 * It holds work back from that runner and starts nothing; a runner that starts again is asked again.
 */
export class RunnerRefusedKindsRepo {
  constructor(private readonly db: D1Database) {}

  /** An Actions run's own identity lives for one job, so its refusal says nothing about a next one. */
  async record(runnerId: string, kind: JobKind, at: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO runner_refused_kinds (runner_id, kind, refused_at)
         SELECT id, ?2, ?3 FROM runners
         WHERE id = ?1 AND revoked_at IS NULL AND isolation <> 'actions-ephemeral'
         ON CONFLICT (runner_id, kind) DO UPDATE SET refused_at = excluded.refused_at`,
      )
      .bind(runnerId, kind, at)
      .run();
  }

  /** The runner started again, perhaps as another release: what it refused before says nothing now. */
  async clear(runnerId: string): Promise<void> {
    await this.db.prepare('DELETE FROM runner_refused_kinds WHERE runner_id = ?1').bind(runnerId).run();
  }

  /**
   * The kinds nothing would run on `slug` now: a runner that may take the project's jobs refused the kind, and every
   * other such runner is offline or refused it too. A kind nobody refused is never here, so a project without a
   * runner, or with one that sleeps, starts as before. An Actions project's jobs go to fresh runs: none.
   */
  async blockedOf(slug: string, now: string): Promise<readonly JobKind[]> {
    const { results } = await this.db
      .prepare(
        `SELECT DISTINCT k.kind FROM projects p JOIN accounts a ON a.id = p.account_id
         JOIN runners r ON ${runnerEligibleSql('r', '?2', '?4')}
         JOIN runner_refused_kinds k ON k.runner_id = r.id
         WHERE p.slug = ?1 AND p.dispatch = 'pull'
           AND NOT EXISTS (
             SELECT 1 FROM runners o
             WHERE ${runnerEligibleSql('o', '?2', '?4')}
               AND o.last_seen_at IS NOT NULL AND (julianday(?2) - julianday(o.last_seen_at)) * 86400.0 <= ?3
               AND NOT ${runnerRefusesKindSql('o.id', 'k.kind')})
         ORDER BY k.kind`,
      )
      .bind(slug, now, RUNNER_ONLINE_WINDOW_SECONDS, RUNNER_POLICY_OFFLINE_DEFAULT_SECONDS)
      .all<{ kind: string }>();
    return results.map((row) => row.kind).filter(isJobKind);
  }

  async isBlocked(slug: string, kind: JobKind, now: string): Promise<boolean> {
    return (await this.blockedOf(slug, now)).includes(kind);
  }
}
