import {
  REVIEW_JOB_ROLES,
  isReviewJobRole,
  runnerIdsOfPolicy,
  type GateShadowWindowDto,
  type ReviewJobRole,
  type RunnerPolicy,
} from '@shared/contracts';
import { runnerFitsAccessSourceSql, runnerServesSql } from '../team-config/access-source';

/** A self-hosted runner that may take the project's review jobs, with the review roles it holds a live key for. */
export interface ReviewRunnerRecord {
  readonly id: string;
  readonly name: string;
  readonly liveRoles: readonly ReviewJobRole[];
}

export interface ReviewPlacementRecord {
  readonly dispatch: 'pull' | 'actions';
  /** The project's own placement, else the account's default, as stored JSON; `null` is `any`. */
  readonly policy: string | null;
  readonly runners: readonly ReviewRunnerRecord[];
}

/** One `gate-shadow` notice of an `orchestrate` step (plugin `pr gate`, #1105). */
export interface ShadowNoticeRecord {
  readonly at: string;
  readonly pr: number;
  readonly agree: boolean;
  readonly keys: readonly string[];
  /** The pull request is merged in the console's mirror now. */
  readonly merged: boolean;
}

/** More than a D1 window needs; the newest are read, so the window's start is never cut off by older noise. */
export const SHADOW_NOTICES_READ_MAX = 2000;

const SHADOW_KEY = /^[a-z_]{1,32}$/;
const SHADOW_KEYS_MAX = 8;

/**
 * What the owner's gate-source switch waits for (#1106): which runners may take the project's review jobs and their
 * live role keys, and the shadow compares the plugin reported. Read only; nothing here authorises a write.
 */
export class GateReadinessRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * The unrevoked, non-Actions runners the claim could give a review job of `slug` to by account, scope (D3 applied)
   * and access source. Placement is left to `admittedReviewRunners`, since `failover` admits its fallbacks only while
   * the preferred one is silent, and readiness must hold for every runner a review may land on.
   */
  async placementOf(slug: string): Promise<ReviewPlacementRecord | null> {
    const project = await this.db
      .prepare(
        `SELECT p.dispatch, COALESCE(p.runner_policy, a.default_runner_policy) AS policy
         FROM projects p JOIN accounts a ON a.id = p.account_id
         WHERE p.slug = ?1 AND p.archived_at IS NULL`,
      )
      .bind(slug)
      .first<{ dispatch: string; policy: string | null }>();
    if (project === null) {
      return null;
    }
    const { results } = await this.db
      .prepare(
        `SELECT r.id, r.name,
           (SELECT json_group_array(k.role) FROM role_keys k WHERE k.runner_id = r.id AND k.revoked_at IS NULL) AS roles
         FROM projects p JOIN runners r ON r.account_id = p.account_id
         WHERE p.slug = ?1 AND r.revoked_at IS NULL AND r.isolation <> 'actions-ephemeral'
           AND ${runnerServesSql('r', 'p.slug')}
           AND ${runnerFitsAccessSourceSql('r', 'p')}
         ORDER BY r.name, r.id`,
      )
      .bind(slug)
      .all<{ id: string; name: string; roles: unknown }>();
    return {
      dispatch: project.dispatch === 'actions' ? 'actions' : 'pull',
      policy: project.policy,
      runners: results.map((row) => ({ id: row.id, name: row.name, liveRoles: rolesOf(row.roles) })),
    };
  }

  /**
   * The `gate-shadow` notices of the project's `orchestrate` steps, oldest first. Only that kind: the step that judges
   * merges is console-enqueued and runs no developer agent, so a dev or review job cannot fill the window with its own
   * agreements. A payload that is not a compare is skipped, never guessed at.
   */
  async shadowNoticesOf(slug: string): Promise<ShadowNoticeRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT at, pr, verdict, keys, merged FROM (
           SELECT e.at, e.id,
             json_extract(e.payload, '$.pr') AS pr,
             json_extract(e.payload, '$.gate_shadow') AS verdict,
             json_extract(e.payload, '$.keys') AS keys,
             EXISTS (SELECT 1 FROM pull_requests pr WHERE pr.project_slug = j.project_slug
                     AND pr.number = json_extract(e.payload, '$.pr') AND pr.state = 'merged') AS merged
           FROM jobs j JOIN job_events e ON e.job_id = j.id
           WHERE j.project_slug = ?1 AND j.kind = 'orchestrate' AND e.kind = 'notice'
             AND json_extract(e.payload, '$.gate_shadow') IN ('agree', 'mismatch')
           ORDER BY e.at DESC, e.id DESC LIMIT ?2)
         ORDER BY at, id`,
      )
      .bind(slug, SHADOW_NOTICES_READ_MAX)
      .all<{ at: string; pr: unknown; verdict: string; keys: unknown; merged: number }>();
    return results.flatMap((row) => {
      const pr = row.pr;
      if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1) {
        return [];
      }
      return [
        {
          at: row.at,
          pr,
          agree: row.verdict === 'agree',
          keys: shadowKeysOf(row.keys),
          merged: row.merged === 1,
        },
      ];
    });
  }

  /** The newest `gate-shadow` notice an `orchestrate` step posted about pull request `pr`, or `null`. */
  async latestShadowOf(slug: string, pr: number): Promise<ShadowNoticeRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT e.at, json_extract(e.payload, '$.gate_shadow') AS verdict, json_extract(e.payload, '$.keys') AS keys
         FROM jobs j JOIN job_events e ON e.job_id = j.id
         WHERE j.project_slug = ?1 AND j.kind = 'orchestrate' AND e.kind = 'notice'
           AND json_extract(e.payload, '$.gate_shadow') IN ('agree', 'mismatch')
           AND json_extract(e.payload, '$.pr') = ?2
         ORDER BY e.at DESC, e.id DESC LIMIT 1`,
      )
      .bind(slug, pr)
      .first<{ at: string; verdict: string; keys: unknown }>();
    return row === null
      ? null
      : { at: row.at, pr, agree: row.verdict === 'agree', keys: shadowKeysOf(row.keys), merged: false };
  }
}

/** The runners a review may land on under `policy`: all of them for `any`, else exactly the ones it names. */
export function admittedReviewRunners(
  runners: readonly ReviewRunnerRecord[],
  policy: RunnerPolicy,
): ReviewRunnerRecord[] {
  if (policy.mode === 'any') {
    return [...runners];
  }
  const named = new Set(runnerIdsOfPolicy(policy));
  return runners.filter((runner) => named.has(runner.id));
}

export function missingRolesOf(runner: ReviewRunnerRecord): ReviewJobRole[] {
  return REVIEW_JOB_ROLES.filter((role) => !runner.liveRoles.includes(role));
}

/** `json_group_array` always yields a JSON array; a malformed one reads as no live roles rather than failing the read. */
function rolesOf(value: unknown): ReviewJobRole[] {
  return jsonArrayOf(value).filter(isReviewJobRole);
}

/** `$.keys` arrives as JSON text from `json_extract`; only short lowercase key names survive, so text stays data. */
function shadowKeysOf(value: unknown): string[] {
  return jsonArrayOf(value)
    .filter((key): key is string => typeof key === 'string' && SHADOW_KEY.test(key))
    .slice(0, SHADOW_KEYS_MAX);
}

/** The elements of a JSON array SQLite returned as text; anything else (not text, not JSON, not an array) is empty. */
function jsonArrayOf(value: unknown): unknown[] {
  if (typeof value !== 'string') {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return [];
    }
    throw error;
  }
  return Array.isArray(parsed) ? parsed : [];
}

/** The API answers the window as computed here, so the record is the contract's DTO. */
export type ShadowWindow = GateShadowWindowDto;

const DAY_MS = 86_400_000;

/**
 * Owner decision D1 (a): at least `minPrs` merged pull requests compared with zero mismatches, over at least `minDays`,
 * whichever is later. A mismatch restarts the window, so the window holds agreements only.
 */
export function shadowWindowOf(
  notices: readonly ShadowNoticeRecord[],
  now: string,
  minPrs: number,
  minDays: number,
): ShadowWindow {
  let lastMismatchIndex = -1;
  notices.forEach((notice, index) => {
    if (!notice.agree) {
      lastMismatchIndex = index;
    }
  });
  const mismatch = lastMismatchIndex < 0 ? undefined : notices[lastMismatchIndex];
  const window = notices.slice(lastMismatchIndex + 1);
  const since = window[0]?.at ?? null;
  const mergedPrs = new Set(window.filter((notice) => notice.merged).map((notice) => notice.pr)).size;
  const elapsed = since === null ? 0 : Date.parse(now) - Date.parse(since);
  const days = Number.isFinite(elapsed) && elapsed > 0 ? Math.floor(elapsed / DAY_MS) : 0;
  return {
    since,
    mergedPrs,
    days,
    lastMismatch: mismatch === undefined ? null : { pr: mismatch.pr, at: mismatch.at, keys: mismatch.keys },
    met: since !== null && mergedPrs >= minPrs && days >= minDays,
  };
}
