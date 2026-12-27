import { effectiveRunnerCapOf, type JobHeldDto, type LimitCap } from '@shared/contracts';

/**
 * Why a queued job waits (#1326 §4.3): a pure function of the claim's own terms as the server read them, judged in
 * the claim's order — the account's entitled concurrency, the role's `max_parallel`, then every eligible runner's
 * slots under `min(maxConcurrency, policy cap)`. Derived on every read, never stored: a reading that arrives or a job
 * that finishes changes the answer at once.
 */

/** One queued pull job's runner-independent terms (`JobsRepo.heldJobFactsOf`). */
export interface HeldJobFacts {
  readonly id: string;
  readonly needsLocal: boolean;
  /** "Stop everything" (#1559) is on: it holds the job whatever else does, and only a resume lifts it. */
  readonly isAccountStopped: boolean;
  /** Nothing outside the concurrency terms stops the claim (pause, budget, role off, archive): those have own lines. */
  readonly isAdmitted: boolean;
  readonly roleLive: number;
  readonly roleMaxParallel: number;
  readonly accountInFlight: number;
  readonly entitledConcurrency: number;
}

/** An eligible runner online and not paused (`RunnersRepo.eligibleRunnersOf`) with its policy cap. */
export interface HeldRunnerFacts {
  readonly id: string;
  readonly isLocal: boolean;
  readonly maxConcurrency: number;
  readonly live: number;
  /** `undefined` when the runner has no reading: the policy caps nothing then. */
  readonly cap: LimitCap | undefined;
}

interface RunnerHold extends JobHeldDto {
  readonly reason: 'limit-reset' | 'policy-cap' | 'runner-cap';
}

/** A runner with every slot taken: the term that binds it. `null` while it has a free slot. */
function runnerHoldOf(runner: HeldRunnerFacts): RunnerHold | null {
  const policyCap = runner.cap?.cap ?? null;
  if (runner.live < effectiveRunnerCapOf(runner.maxConcurrency, policyCap)) {
    return null;
  }
  const until = runner.cap?.until ?? null;
  if (policyCap === 0) {
    return { reason: 'limit-reset', until, cap: 0, runnerId: null };
  }
  if (policyCap !== null && policyCap < runner.maxConcurrency) {
    return { reason: 'policy-cap', until, cap: policyCap, runnerId: runner.id };
  }
  return { reason: 'runner-cap', until: null, cap: runner.maxConcurrency, runnerId: runner.id };
}

const HOLD_PRECEDENCE: readonly RunnerHold['reason'][] = ['limit-reset', 'policy-cap', 'runner-cap'];

/** Earliest known `until` first; an unknown one last. */
const byUntil = (a: RunnerHold, b: RunnerHold): number =>
  a.until === b.until ? 0 : a.until === null ? 1 : b.until === null ? -1 : a.until < b.until ? -1 : 1;

/**
 * The hold of every job of `jobs`: `null` when nothing holds it (claimable, or held by a term with its own line — a
 * pause, the budget, a role switched off, no eligible runner, a plan of zero). With every eligible runner full, the
 * reason with the highest precedence (`limit-reset` > `policy-cap` > `runner-cap`) wins, and among its runners the
 * earliest reset (UX §6.1: several runners could take it).
 */
export function heldReasonsOf(
  jobs: readonly HeldJobFacts[],
  runners: readonly HeldRunnerFacts[],
): ReadonlyMap<string, JobHeldDto | null> {
  const held = new Map<string, JobHeldDto | null>();
  for (const job of jobs) {
    held.set(job.id, heldReasonOf(job, runners));
  }
  return held;
}

function heldReasonOf(job: HeldJobFacts, runners: readonly HeldRunnerFacts[]): JobHeldDto | null {
  if (job.isAccountStopped) {
    return { reason: 'account-stopped', until: null, cap: null, runnerId: null };
  }
  if (!job.isAdmitted) {
    return null;
  }
  // A plan of zero is the Needs-you row `noConcurrency` (#746), not a wait.
  if (job.entitledConcurrency > 0 && job.accountInFlight >= job.entitledConcurrency) {
    return { reason: 'plan-cap', until: null, cap: job.entitledConcurrency, runnerId: null };
  }
  if (job.roleLive >= job.roleMaxParallel) {
    return { reason: 'team-cap', until: null, cap: job.roleMaxParallel, runnerId: null };
  }
  const candidates = runners.filter((runner) => !job.needsLocal || runner.isLocal);
  if (candidates.length === 0) {
    return null;
  }
  const holds: RunnerHold[] = [];
  for (const runner of candidates) {
    const hold = runnerHoldOf(runner);
    if (hold === null) {
      return null;
    }
    holds.push(hold);
  }
  for (const reason of HOLD_PRECEDENCE) {
    const winner = holds.filter((hold) => hold.reason === reason).sort(byUntil)[0];
    if (winner !== undefined) {
      return winner;
    }
  }
  return null;
}

/**
 * A hold as a reader may see it (ADR 0013, UX §6.1): runners and the policy are the account owner's, so for anyone
 * else `runnerId` is dropped and a full runner reads `runner-cap` with no number and no time — `policy-cap` would tell
 * that the policy runs the runner below its own cap. `limit-reset` keeps its time (Q3: "limited until"); the team's
 * and the plan's caps stay.
 */
export function heldForViewerOf(held: JobHeldDto | null, isOwner: boolean): JobHeldDto | null {
  if (held === null || isOwner) {
    return held;
  }
  if (held.reason === 'policy-cap' || held.reason === 'runner-cap') {
    return { reason: 'runner-cap', until: null, cap: null, runnerId: null };
  }
  return { ...held, runnerId: null };
}
