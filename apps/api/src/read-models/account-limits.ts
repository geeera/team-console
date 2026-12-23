import {
  DEFAULT_LIMIT_POLICY,
  RUNNER_LIMITS_REPORT_MIN_VERSION,
  RUNNER_ONLINE_WINDOW_SECONDS,
  isLimitReadingValid,
  effectiveRunnerVersionOf,
  isRunnerVersionBelow,
  limitCapOf,
  type AccountLimitPolicyDto,
  type AccountLimitsDto,
  type LimitCap,
  type LimitSignIn,
  type LimitTrendDayDto,
  type LimitsNextResetDto,
  type LimitsNowDto,
  type LimitsRunnerDto,
  type LimitsRunnerPresence,
  type RunnerLimitReadingDto,
  type RunnerSpendDto,
} from '@shared/contracts';
import type { AccountLimitPolicy, RunnerLiveJobs, RunnerRecord } from '@worker/db';

/**
 * «Лимиты» (#1326 S2): the account owner's `AccountLimitsDto` from facts the route read, pure so every rule has a
 * table spec. Numbers, enums, instants and the runner's own name only.
 */

export interface AccountLimitsFacts {
  readonly now: Date;
  readonly timezone: string;
  /** The account's entitled concurrency (`entitlementsOf(account).maxConcurrency`, #746). */
  readonly planCap: number;
  /** Unrevoked runners of the account, Actions identities left out. */
  readonly runners: readonly RunnerRecord[];
  readonly readings: ReadonlyMap<string, readonly RunnerLimitReadingDto[]>;
  readonly trends: ReadonlyMap<string, readonly LimitTrendDayDto[]>;
  readonly spend: ReadonlyMap<string, RunnerSpendDto>;
  readonly live: RunnerLiveJobs;
  readonly policy: AccountLimitPolicyDto;
}

const NO_CAP: LimitCap = { cap: null, basis: 'none', window: null, until: null };

/**
 * How the runner signs in, from its declared access sources (#775): an API key alone, a subscription alone, else what
 * its readings say (only a subscription sign-in reports windows), else unknown.
 */
export function signInOf(runner: RunnerRecord, readings: readonly RunnerLimitReadingDto[]): LimitSignIn {
  const sources = runner.capabilities.accessSources;
  if (sources !== undefined && sources.length === 1 && sources[0] === 'api_key') {
    return 'api_key';
  }
  if (sources !== undefined && sources.length === 1 && sources[0] === 'subscription') {
    return 'subscription';
  }
  return readings.length > 0 ? 'subscription' : 'unknown';
}

function presenceOf(
  runner: RunnerRecord,
  now: Date,
): { presence: LimitsRunnerPresence; pausedUntil: string | null } {
  const online =
    runner.lastSeenAt !== null &&
    now.getTime() - Date.parse(runner.lastSeenAt) <= RUNNER_ONLINE_WINDOW_SECONDS * 1000;
  const pausedUntil =
    runner.pause !== null && Date.parse(runner.pause.until) > now.getTime() ? runner.pause.until : null;
  if (!online) {
    return { presence: 'offline', pausedUntil };
  }
  return { presence: pausedUntil === null ? 'online' : 'paused', pausedUntil };
}

/** Subscription runners first (the page's order), then by name. */
function byKindThenName(a: LimitsRunnerDto, b: LimitsRunnerDto): number {
  const rank = (runner: LimitsRunnerDto): number => (runner.signIn === 'api_key' ? 1 : 0);
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}

export function limitsRunnerOf(runner: RunnerRecord, facts: AccountLimitsFacts): LimitsRunnerDto {
  const windows = facts.readings.get(runner.id) ?? [];
  const signIn = signInOf(runner, windows);
  const isApiKey = signIn === 'api_key';
  return {
    runnerId: runner.id,
    name: runner.name,
    signIn,
    ...presenceOf(runner, facts.now),
    maxConcurrency: runner.capabilities.maxConcurrency,
    running: facts.live.running.get(runner.id) ?? 0,
    // A runner that already sent a reading reports, whatever its label; a dev build's label is no SemVer.
    reports:
      isApiKey ||
      windows.length > 0 ||
      !isRunnerVersionBelow(
        effectiveRunnerVersionOf(runner.version, runner.capabilities),
        RUNNER_LIMITS_REPORT_MIN_VERSION,
      ),
    windows: isApiKey ? [] : windows,
    trend: isApiKey ? [] : (facts.trends.get(runner.id) ?? []),
    cap: isApiKey ? NO_CAP : limitCapOf(windows, facts.policy.policy, facts.now),
    spend: isApiKey ? (facts.spend.get(runner.id) ?? null) : null,
  };
}

/**
 * «Сейчас одновременно»: the online runners' slots, each lowered by the rule (a subscription runner's cap), then by
 * the plan. The source is what binds — the rule when it took slots away and the plan does not bind tighter, else the
 * plan when it is no wider than the runners, else the runners. Held jobs count only while the rule binds and every
 * slot it leaves is busy; the claim's own reasons per job are slice 3's.
 */
export function limitsNowOf(runners: readonly LimitsRunnerDto[], facts: AccountLimitsFacts): LimitsNowDto {
  const online = runners.filter((runner) => runner.presence === 'online');
  const runnerSlots = online.reduce((total, runner) => total + runner.maxConcurrency, 0);
  const ruleSlots = online.reduce(
    (total, runner) => total + Math.min(runner.maxConcurrency, runner.cap.cap ?? runner.maxConcurrency),
    0,
  );
  const cap = Math.min(facts.planCap, ruleSlots);
  // No runner on line: the zero comes from that, not from the runners' settings.
  const source =
    online.length === 0
      ? 'offline'
      : ruleSlots < runnerSlots && ruleSlots <= facts.planCap
        ? 'policy'
        : facts.planCap <= runnerSlots
          ? 'plan'
          : 'runner';
  const running = facts.live.total;
  return {
    cap,
    source,
    running,
    held: source === 'policy' && running >= cap ? facts.live.queued : 0,
    nextReset: nextResetOf(runners, facts.now),
  };
}

function nextResetOf(runners: readonly LimitsRunnerDto[], now: Date): LimitsNextResetDto | null {
  let next: LimitsNextResetDto | null = null;
  for (const runner of runners) {
    for (const reading of runner.windows) {
      if (
        reading.resetsAt !== null &&
        isLimitReadingValid(reading, now) &&
        (next === null || reading.resetsAt < next.at)
      ) {
        next = { at: reading.resetsAt, window: reading.window, runnerId: runner.runnerId };
      }
    }
  }
  return next;
}

export function accountLimitsOf(facts: AccountLimitsFacts): AccountLimitsDto {
  const runners = facts.runners.map((runner) => limitsRunnerOf(runner, facts)).sort(byKindThenName);
  return {
    generatedAt: facts.now.toISOString(),
    timezone: facts.timezone,
    now: limitsNowOf(runners, facts),
    runners,
    policy: facts.policy,
  };
}

/** The policy block: the stored rule or the default, the revision a save sends back, and who changed it last. */
export function accountLimitPolicyOf(
  stored: AccountLimitPolicy,
  changed: { readonly at: string; readonly actor: string } | null,
  callerActor: string,
): AccountLimitPolicyDto {
  return {
    policy: stored.policy ?? DEFAULT_LIMIT_POLICY,
    isDefault: stored.policy === null,
    revision: stored.revision,
    changed: changed === null ? null : { at: changed.at, byYou: changed.actor === callerActor },
  };
}
