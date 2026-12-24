import type { RunnerDto } from '@shared/contracts';

/**
 * Why no runner of the account can take work (#1552), in the order the console looks for it — the first match wins:
 * no runner at all; none on the minimum version; none of the up-to-date ones on line; every online one's last check
 * failed on the Claude sign-in; none of the rest serves a project.
 */
export const RUNNER_HELP_PROBLEMS = ['no-runner', 'outdated', 'offline', 'sign-in', 'no-projects'] as const;
export type RunnerHelpProblem = (typeof RUNNER_HELP_PROBLEMS)[number];

export const isRunnerHelpProblem = (value: unknown): value is RunnerHelpProblem =>
  (RUNNER_HELP_PROBLEMS as readonly unknown[]).includes(value);

/** The problem a runner states is about, and how many other runners the account holds (the «Ещё N» line). */
export interface RunnerHelpSubject {
  readonly subject: RunnerDto;
  readonly others: number;
}

export type RunnerHelp =
  | { readonly kind: 'healthy' }
  | { readonly kind: 'no-runner' }
  | ({ readonly kind: Exclude<RunnerHelpProblem, 'no-runner'> } & RunnerHelpSubject);

/** A failed check on one of these means the runner has no usable Claude sign-in or key (the check's C5 states). */
export const SIGN_IN_CHECK_REASONS: readonly string[] = [
  'credential-missing',
  'credential-unreadable',
  'credential-not-allowed',
];

/** The runner's last check failed on its Claude sign-in. An API without `lastCheck` reads as "not known to fail". */
export function hasFailedSignIn(runner: RunnerDto): boolean {
  const check = runner.lastCheck;
  return (
    check !== undefined &&
    check !== null &&
    check.state === 'failed' &&
    check.reason !== null &&
    SIGN_IN_CHECK_REASONS.includes(check.reason)
  );
}

const seenAtOf = (runner: RunnerDto): number =>
  runner.lastSeenAt === null ? Number.NEGATIVE_INFINITY : Date.parse(runner.lastSeenAt);

const checkedAtOf = (runner: RunnerDto): number =>
  runner.lastCheck === undefined || runner.lastCheck === null
    ? Number.NEGATIVE_INFINITY
    : Date.parse(runner.lastCheck.finishedAt);

/** The runner nearest to working by `rank` (higher first); a tie keeps the list's order (`Array.sort` is stable). */
function nearest(runners: readonly RunnerDto[], rank: (runner: RunnerDto) => number): RunnerDto {
  const [first] = [...runners].sort((a, b) => rank(b) - rank(a));
  if (first === undefined) {
    throw new Error('nearest() needs at least one runner');
  }
  return first;
}

/**
 * The account's runners as the help sees them (#1552): every machine that could take work. A revoked runner is gone,
 * and a GitHub Actions identity lives for one job and is not the owner's machine.
 */
export function machinesOf(runners: readonly RunnerDto[]): readonly RunnerDto[] {
  return runners.filter((runner) => runner.revokedAt === null && runner.isolation !== 'actions-ephemeral');
}

/**
 * Which problem holds the account's work back, if any (#1552 UX §3). `runners` in display order. A hosted runner or
 * a paused one means work can run (a usage limit lapses by itself), so the account is healthy then. The subject of
 * each state is the runner nearest to working among those that state's own filter step kept.
 */
export function runnerHelpOf(runners: readonly RunnerDto[]): RunnerHelp {
  const machines = machinesOf(runners);
  if (machines.length === 0) {
    return { kind: 'no-runner' };
  }
  if (machines.some((runner) => runner.hosted || runner.pause !== null)) {
    return { kind: 'healthy' };
  }
  const others = machines.length - 1;
  const upToDate = machines.filter((runner) => !runner.belowMinimum);
  if (upToDate.length === 0) {
    return { kind: 'outdated', subject: nearest(machines, seenAtOf), others };
  }
  const online = upToDate.filter((runner) => runner.online);
  if (online.length === 0) {
    return { kind: 'offline', subject: nearest(upToDate, seenAtOf), others };
  }
  const signedIn = online.filter((runner) => !hasFailedSignIn(runner));
  if (signedIn.length === 0) {
    return { kind: 'sign-in', subject: nearest(online, checkedAtOf), others };
  }
  if (signedIn.every((runner) => runner.servedProjects.length === 0)) {
    return { kind: 'no-projects', subject: nearest(signedIn, seenAtOf), others };
  }
  return { kind: 'healthy' };
}

/**
 * Whether the account has a project a runner must serve (#1552 UX §2): the API's count of active pull projects, or,
 * from an API without it, any active project at all. `null` while neither is known yet.
 */
export function needsRunnerOf(
  pullProjects: number | undefined,
  activeProjects: number | null,
): boolean | null {
  if (pullProjects !== undefined) {
    return pullProjects > 0;
  }
  return activeProjects === null ? null : activeProjects > 0;
}

/**
 * #1552 UX §4.5 (owner decision D3): a runner under `all` that serves nothing cannot be fixed with its projects
 * picker, since what holds it back is the other owners' projects; the help then points to Settings › Runners.
 */
export function isHeldByOtherOwners(runner: RunnerDto): boolean {
  return runner.projectScope === 'all' && runner.servedProjects.length === 0;
}
