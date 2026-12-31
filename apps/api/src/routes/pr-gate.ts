import { Hono } from 'hono';
import {
  checkGateSourceInput,
  gateSwitchBlockersOf,
  resolveTeamConfig,
  type GateCiDto,
  type GateDto,
  type GateMergeEvidenceDto,
  type GateMergeable,
  type GateReadinessDto,
  type GateSourceDto,
  type GateSourceStatusDto,
  type SprintCiState,
  type TeamGates,
  type VerdictDto,
  type VerdictListDto,
  MERGE_EVIDENCE_MAX_AGE_DAYS,
  SHADOW_WINDOW_MIN_DAYS,
  SHADOW_WINDOW_MIN_MERGED_PRS,
} from '@shared/contracts';
import { problem, type ProblemExtensionValue, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  GateEvidenceRepo,
  GateReadinessRepo,
  GateSourceRepo,
  admittedReviewRunners,
  effectivePolicyOf,
  mergeEvidenceOf,
  missingRolesOf,
  shadowWindowOf,
  PullRequestsRepo,
  TeamConfigRepo,
  VerdictsRepo,
  type PullRequestGateTarget,
  type VerdictRecord,
  isVerdictCurrent,
} from '@worker/db';
import {
  coded,
  itemRefs,
  judgeGate,
  namesItem,
  type GateRole,
  type MissingReason,
  type VerdictMap,
  type VerdictState,
} from '@worker/gate';
import type { RepoName } from '@worker/github';
import { VcsError, type RepoRef, type VcsAdapter } from '@worker/vcs';
import { GitHubVcsAdapter } from '@worker/vcs-github';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import { gateDtoOf, mergeableOf } from '../gate/gate-dto';
import { judgeGitHubPullRequest } from '../gate/github-judgement';
import { headChecksOf } from '../gate/head-checks';
import { linkedItemsOf, securityReadsOf } from '../gate/security-reads';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { repoOf, trackerProjectOf } from '../projects/lookup';
import type { OwnerConnectionSource } from '../projects/owner-connection';
import { repoIdOf } from '../read-models/repo-id';
import { SubrequestBudget } from '../read-models/subrequest-budget';
import { trackerWriteRefusal } from '../tracker/context';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';
import { freshOf, pullRequestNumberOf } from './pull-requests';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';

/**
 * Subrequests of one console-tracker gate read, cold isolate: token 2 + the repository by id 1 + `project.yml` on the
 * base branch 1 + one page of changed files 1 + the head's CI 1 only when the mirror's is stale or unknown + an open
 * pull request's mergeability 1 + the names of its checks 3 only when CI has not passed. D1: the pull request with
 * the project's gate source, the current team config, the linked items, the verdict of each role in force — 4
 * queries. The GitHub-tracker judgement has its own, `GITHUB_GATE_BUDGET`.
 */
export const GATE_READ_BUDGET = 10;

export const ROLE_OF_VERDICT: Readonly<Record<VerdictRecord['role'], GateRole>> = {
  qa: 'QA',
  reviewer: 'REVIEW',
  security: 'SECURITY',
};

/** The mirror's CI in `pr gate`'s words: only `success` lets the verdicts decide; no checks at all is pending. */
const GATE_CI_OF: Readonly<Record<SprintCiState, GateCiDto['state']>> = {
  success: 'pass',
  failure: 'fail',
  pending: 'pending',
  none: 'pending',
  unknown: 'unknown',
};

/**
 * `GET …/prs/:number/gate` and the owner's `PUT …/gate-source` (#1103, Phase 2-C S2; architect note on #446 §3):
 * the console's merge gate, a port of the plugin's `pr gate` (`@worker/gate`), judged with the policy set in the
 * console and verdict rows, never with anything the pull request itself can change.
 */
export function createGateRoutes(
  github: ApiGitHub,
  owners: OwnerConnectionSource,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/prs/:number/gate', trackerAccess(`GET ${P}/prs/:number/gate`), async (c) =>
      readGate(c, github, owners),
    )
    .get('/:slug/prs/:number/verdicts', trackerAccess(`GET ${P}/prs/:number/verdicts`), async (c) =>
      listVerdicts(c),
    )
    .get('/:slug/gate-source', trackerAccess(`GET ${P}/gate-source`), async (c) => readGateSource(c))
    .put(
      '/:slug/gate-source',
      trackerAccess(`PUT ${P}/gate-source`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => setGateSource(c),
    );
}

function verdictMapOf(
  rows: readonly VerdictRecord[],
  target: Pick<PullRequestGateTarget, 'headSha' | 'baseRef'>,
): VerdictMap {
  const map: Partial<Record<GateRole, VerdictState>> = {};
  for (const row of rows) {
    map[ROLE_OF_VERDICT[row.role]] = {
      verdict: row.verdict === 'approved' ? 'APPROVED' : 'CHANGES REQUESTED',
      current: isVerdictCurrent(row, target),
      at: row.createdAt,
    };
  }
  return map;
}

/** The head's CI: the mirror's while it is fresh, else read from the provider; a failed read is `unknown`. */
async function ciStateOf(
  vcs: VcsAdapter,
  ref: RepoRef,
  target: PullRequestGateTarget,
): Promise<GateCiDto['state']> {
  if (!target.ciStale && target.ciState !== 'unknown') {
    return GATE_CI_OF[target.ciState];
  }
  try {
    return GATE_CI_OF[await vcs.ci.status(ref, target.headSha)];
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    return 'unknown';
  }
}

/** The state as judged, with the names that explain anything but a pass. */
async function liveCiDtoOf(
  vcs: VcsAdapter,
  ref: RepoRef,
  headSha: string,
  state: GateCiDto['state'],
): Promise<GateCiDto> {
  const checks = state === 'pass' ? null : await headChecksOf(vcs, ref, headSha);
  return checks === null ? { state } : { state, failing: checks.failing, pending: checks.pending };
}

/** The mirror keeps no mergeability: read live, and only said of the head this answer judges. */
async function liveMergeableOf(
  vcs: VcsAdapter,
  ref: RepoRef,
  target: PullRequestGateTarget,
): Promise<GateMergeable> {
  if (target.state !== 'open') {
    return 'unknown';
  }
  try {
    const pull = await vcs.pullRequests.detail(ref, target.number);
    return pull === null || pull.headSha !== target.headSha || pull.baseRef !== target.baseRef
      ? 'unknown'
      : mergeableOf(pull.mergeable);
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    return 'unknown';
  }
}

/** What blocks the merge besides CI and the verdicts. */
function blockersOf(target: PullRequestGateTarget, linkedKeys: readonly string[]): MissingReason[] {
  const blockers: MissingReason[] = [];
  if (target.state !== 'open') {
    blockers.push(
      coded(target.state === 'merged' ? 'pr-merged' : 'pr-closed', `pull request: ${target.state}`),
    );
  }
  if (target.headFork === true) {
    blockers.push(coded('fork-head', 'fork head'));
  } else if (target.headFork === null) {
    blockers.push(
      coded(
        'head-repository-unknown',
        `head repository unknown: read the pull request again (prs/${String(target.number)}?fresh=1)`,
      ),
    );
  }
  // #537 item 2: a head branch renamed away from its item no longer says which item it is for.
  const refs = itemRefs(target.headRef, '', '', true);
  if (linkedKeys.length > 0 && !linkedKeys.some((key) => namesItem(refs, key))) {
    blockers.push(
      coded(
        'branch-names-no-item',
        `head branch ${target.headRef} names no linked item (${linkedKeys.slice(0, 3).join(', ')})`,
      ),
    );
  }
  return blockers;
}

async function adapterOf(github: ApiGitHub, env: ApiEnv, repo: RepoName): Promise<VcsAdapter> {
  const budget = new SubrequestBudget(GATE_READ_BUDGET);
  return new GitHubVcsAdapter(await budget.connectionFor(await github.connect(env), repo));
}

/**
 * One judgement for both trackers (#1556 S1.1), `judgeGate` underneath: a console-tracker project from D1 and the
 * console's policy, a project still on GitHub Issues live from GitHub. A job reading a GitHub-tracker project keeps
 * the 409 `tracker-not-cut-over` the plugin's `pr gate` reads as "judge it yourself" (its contract fixture): the
 * plugin must not take this judgement for its shadow before it knows the new answer.
 */
async function readGate(c: Context, github: ApiGitHub, owners: OwnerConnectionSource): Promise<Response> {
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const project = trackerProjectOfContext(c);
  const notCutOver = trackerWriteRefusal(c, trackerProjectOf(project), {
    detail: 'The console judges merges once the project has moved to the console',
  });
  if (notCutOver === null) {
    return readConsoleGate(c, github, owners, number);
  }
  if (policyActorOfContext(c).kind === 'job') {
    return notCutOver;
  }
  return readGitHubGate(c, github, owners, number);
}

async function readGitHubGate(
  c: Context,
  github: ApiGitHub,
  owners: OwnerConnectionSource,
  number: number,
): Promise<Response> {
  const fresh = freshOf(c);
  if (fresh instanceof Response) {
    return fresh;
  }
  const project = trackerProjectOfContext(c);
  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const repoId = await repoIdOf(c, github, owners, project, repo);
  if (repoId instanceof Response) {
    return repoId;
  }
  const outcome = await judgeGitHubPullRequest({
    github,
    env: c.env,
    project,
    repo,
    repoId,
    number,
    fresh,
    now: () => github.now(),
  });
  if (outcome.kind === 'not-found') {
    return problem(c, {
      type: 'pull-request-not-found',
      title: 'Not found',
      status: 404,
      detail: 'GitHub has no such pull request in this repository',
    });
  }
  c.header('Cache-Control', 'no-store');
  return c.json(outcome.dto);
}

async function readConsoleGate(
  c: Context,
  github: ApiGitHub,
  owners: OwnerConnectionSource,
  number: number,
): Promise<Response> {
  const judged = await judgeConsolePullRequest(c, github, owners, number);
  if (judged instanceof Response) {
    return judged;
  }
  c.header('Cache-Control', 'no-store');
  return c.json(judged.gate);
}

export interface JudgedPullRequest {
  readonly gate: GateDto;
  readonly target: PullRequestGateTarget;
  readonly gates: TeamGates;
  /** The verdict in force of each role that gave one. */
  readonly inForce: readonly VerdictRecord[];
}

/** What the settings require of every pull request, as one canonical text: equal texts are equal rules. */
export function requiredRuleOf(gates: TeamGates): string {
  return JSON.stringify({ qa: gates.qa, reviewer: gates.reviewer, code_paths: [...gates.code_paths].sort() });
}

/** The console tracker's judgement of one pull request, or the refusal to answer instead. */
export async function judgeConsolePullRequest(
  c: Context,
  github: ApiGitHub,
  owners: OwnerConnectionSource,
  number: number,
): Promise<JudgedPullRequest | Response> {
  const project = trackerProjectOfContext(c);
  const target = await new PullRequestsRepo(c.env.DB).gateTargetOf(project.slug, number);
  if (target === null) {
    return problem(c, {
      type: 'pull-request-not-found',
      title: 'Not found',
      status: 404,
      detail: 'The console holds no such pull request',
    });
  }
  const { gates, revision } = await consoleGatesOf(c.env.DB, project.slug);
  const linked = await linkedItemsOf(c.env.DB, project, number);
  const inForce = await new VerdictsRepo(c.env.DB).inForcePerRole(target.id);
  const verdicts = verdictMapOf(inForce, target);

  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const repoId = await repoIdOf(c, github, owners, project, repo);
  if (repoId instanceof Response) {
    return repoId;
  }
  const vcs = await adapterOf(github, c.env, repo);
  const ref: RepoRef = { provider: 'github', owner: repo.owner, name: repo.name, externalId: String(repoId) };
  // The registered repository by id: a name that now answers another repository is refused before any read.
  await vcs.repository(ref);
  const reads = await securityReadsOf(vcs, ref, target);
  const ci = await ciStateOf(vcs, ref, target);
  const [ciDto, mergeable] = await Promise.all([
    liveCiDtoOf(vcs, ref, target.headSha, ci),
    liveMergeableOf(vcs, ref, target),
  ]);
  const judged = judgeGate(
    {
      number,
      base: target.baseRef,
      headSha: target.headSha,
      gates,
      revision,
      paths: reads.paths,
      labels: linked.labels,
      unknownReasons: [...linked.reasons, ...reads.unknownReasons],
      baseProjectYml: reads.baseProjectYml,
      verdicts,
      ci: { state: ci },
      ...(reads.unlistedFiles === undefined ? {} : { unlistedFiles: reads.unlistedFiles }),
      blockers: blockersOf(target, linked.keys),
    },
    'the console gate',
  );
  const gate = gateDtoOf(judged, {
    ci: ciDto,
    base: target.baseRef,
    headSha: target.headSha,
    source: 'console',
    gateSource: target.gateSource,
    mergeable,
    draft: target.draft,
    baseSha: null,
    judgedAt: new Date(github.now()).toISOString(),
  });
  return { gate, target, gates, inForce };
}

/** Only `gates` is read, which no access source changes; the owner's console policy, never project.yml's. */
async function consoleGatesOf(db: D1Database, slug: string): Promise<{ gates: TeamGates; revision: number }> {
  const current = await new TeamConfigRepo(db).findCurrent(slug);
  return resolveTeamConfig(current?.config ?? null, {
    revision: current?.revision ?? 0,
    accessSource: 'subscription',
  });
}

/**
 * `PUT …/gate-source {gateSource}` (owner decision D5 (a)): which gate decides the project's merges. The matrix row
 * admits the project's owner alone; the audit row carries the two enums and is written only on a change. The switch
 * to `console` is held (#1137, #1106 Q3 (a)) until the runners are ready and the D1 window or the confirmed merges
 * (#1567) are met; back to `github`
 * is never held, and a repeat of `console` on a console project writes nothing, so it is not judged again.
 */
async function setGateSource(c: Context): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const input = checkGateSourceInput(await jsonBody(c));
  if (!input.ok) {
    const extensions: Record<string, ProblemExtensionValue> = { field: input.field };
    return problem(c, {
      type: 'gate-source-invalid',
      title: 'Invalid request',
      status: 422,
      detail: input.detail,
      extensions,
    });
  }
  const { gateSource } = input.value;
  const repo = new GateSourceRepo(c.env.DB);
  const before = await repo.find(project.slug);
  if (gateSource === 'console' && before !== 'console') {
    const held = await heldSwitchOf(c, project.slug);
    if (held !== null) {
      return held;
    }
  }
  const at = new Date().toISOString();
  const changed = await repo.set({
    slug: project.slug,
    gateSource,
    audit: jobAuditOf(c, project.account_id, at, 'project.gate-source-changed', project.slug, {
      from: before,
      to: gateSource,
    }),
  });
  if (changed) {
    c.get('logger').info('gate source changed', { slug: project.slug, gateSource });
  }
  const body: GateSourceDto = { gateSource };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

/**
 * 409 `gate-source-held` with `blockers` (the contract's `GateSwitchBlocker`s, in fix order) and the window's counts,
 * or `null` when the switch is open. Judged on the same read the owner's GET answers, so the two never disagree; a
 * key revoked between this read and the write is not re-judged (the hold guards a premature switch, not a race).
 */
async function heldSwitchOf(c: Context, slug: string): Promise<Response | null> {
  const status = await gateSourceStatusOf(c.env.DB, slug);
  if (status === null) {
    return projectNotFound(c);
  }
  const blockers = gateSwitchBlockersOf(status);
  if (blockers.length === 0) {
    return null;
  }
  c.get('logger').info('gate source switch held', { slug, blockers });
  const extensions: Record<string, ProblemExtensionValue> = {
    blockers,
    mergedPrs: status.shadow.mergedPrs,
    days: status.shadow.days,
    confirmedMerges: status.evidence.confirmedMerges,
  };
  return problem(c, {
    type: 'gate-source-held',
    title: 'Conflict',
    status: 409,
    detail:
      'The console gate needs every review runner keyed first, and the shadow window or the confirmed merges met',
    extensions,
  });
}

export function verdictDtoOf(row: Omit<VerdictRecord, 'pullRequestId'>): VerdictDto {
  return {
    id: row.id,
    number: row.prNumber,
    headSha: row.headSha,
    role: row.role,
    verdict: row.verdict,
    body: row.body,
    bodySha256: row.bodySha256,
    jobId: row.jobId,
    runnerId: row.runnerId,
    roleKeyId: row.roleKeyId,
    issuedAt: row.issuedAt,
    createdAt: row.createdAt,
  };
}

/**
 * `GET …/prs/:number/verdicts` (#1106): every verdict row of the pull request, newest first, and its newest shadow
 * compare, for the PR view. The matrix row admits the account's people only; the body is the reviewer's text, which
 * the console renders as text.
 */
async function listVerdicts(c: Context): Promise<Response> {
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const project = trackerProjectOfContext(c);
  const verdicts = new VerdictsRepo(c.env.DB);
  const target = await verdicts.targetOf(project.slug, number);
  if (target === null) {
    return problem(c, {
      type: 'pull-request-not-found',
      title: 'Not found',
      status: 404,
      detail: 'The console holds no such pull request',
    });
  }
  const [rows, shadow] = await Promise.all([
    verdicts.listForPullRequest(target.id),
    new GateReadinessRepo(c.env.DB).latestShadowOf(project.slug, number),
  ]);
  const body: VerdictListDto = {
    number,
    headSha: target.headSha,
    verdicts: rows.map((row) => ({ ...verdictDtoOf(row), current: isVerdictCurrent(row, target) })),
    shadow: shadow === null ? null : { agree: shadow.agree, keys: shadow.keys, at: shadow.at },
  };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

/**
 * `GET …/gate-source` (#1106, owner only): the switch's value, whether every runner a review may land on holds a key
 * for every review role (an Actions dispatch makes one per job, D3 (a)), and the D1 shadow window's evidence.
 */
async function readGateSource(c: Context): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const body = await gateSourceStatusOf(c.env.DB, project.slug);
  if (body === null) {
    return projectNotFound(c);
  }
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

function projectNotFound(c: Context): Response {
  return problem(c, {
    type: 'project-not-found',
    title: 'Not found',
    status: 404,
    detail: 'No such project',
  });
}

/** What the read answers and the switch judges; `null` for a project that is gone (archived since the lookup). */
async function gateSourceStatusOf(db: D1Database, slug: string): Promise<GateSourceStatusDto | null> {
  const readinessRepo = new GateReadinessRepo(db);
  const [gateSource, placement, notices, evidence] = await Promise.all([
    new GateSourceRepo(db).find(slug),
    readinessRepo.placementOf(slug),
    readinessRepo.shadowNoticesOf(slug),
    mergeEvidenceNow(db, slug),
  ]);
  if (gateSource === null || placement === null) {
    return null;
  }
  let readiness: GateReadinessDto;
  if (placement.dispatch === 'actions') {
    readiness = { ready: true, runners: [{ kind: 'actions', id: null, name: null, missingRoles: [] }] };
  } else {
    const runners = admittedReviewRunners(placement.runners, effectivePolicyOf(placement.policy, null)).map(
      (runner) => ({
        kind: 'runner' as const,
        id: runner.id,
        name: runner.name,
        missingRoles: missingRolesOf(runner),
      }),
    );
    readiness = {
      ready: runners.length > 0 && runners.every((runner) => runner.missingRoles.length === 0),
      runners,
    };
  }
  const shadow = shadowWindowOf(
    notices,
    new Date().toISOString(),
    SHADOW_WINDOW_MIN_MERGED_PRS,
    SHADOW_WINDOW_MIN_DAYS,
  );
  return { gateSource, readiness, shadow, evidence };
}

async function mergeEvidenceNow(db: D1Database, slug: string): Promise<GateMergeEvidenceDto> {
  const { gates } = await consoleGatesOf(db, slug);
  const since = new Date(Date.now() - MERGE_EVIDENCE_MAX_AGE_DAYS * 86_400_000).toISOString();
  const repo = new GateEvidenceRepo(db);
  const [rehearsal, merges] = await Promise.all([
    repo.rehearsalOf(slug),
    repo.confirmedMergesOf(slug, requiredRuleOf(gates), since),
  ]);
  return mergeEvidenceOf(rehearsal, merges);
}
