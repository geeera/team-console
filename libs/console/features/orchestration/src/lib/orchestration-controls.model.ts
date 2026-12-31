import type { OrchestrationStatus } from '@console/entities/orchestration';
import { ORCHESTRATE_MAX_STEPS, type OrchestrationDto, type RunnerAvailability } from '@shared/contracts';
import { WAIT_KEYS } from './wait-keys';

/**
 * What the one button does now: Start with no run, Stop while a run is on (running or waiting for the owner), and
 * «Остановить сейчас» while a graceful stop lets the current job finish (#1035).
 */
export type ControlsAction = 'start' | 'stop' | 'stop-now';

export interface ControlsInput {
  readonly status: OrchestrationStatus;
  readonly run: OrchestrationDto | null;
  /** The jobs list's `runnerAvailability` (#775); `null` while unknown, which never blocks Start (#812). */
  readonly availability: RunnerAvailability | null;
  /** No connected runner runs a team's steps (#1734), so a Start would be refused. */
  readonly isRefused: boolean;
  /** The i18n key of why nothing may start now (#1559): the account's work is stopped; `null` when it may. */
  readonly offReason: string | null;
  /** A Start or Stop is on its way. */
  readonly isPending: boolean;
}

export interface ControlsView {
  readonly action: ControlsAction;
  /** Shows the spinner: the first read or a command is on its way. */
  readonly isBusy: boolean;
  /** The press does nothing; `reasonKey`, when set, is the visible reason the button points at. */
  readonly isOff: boolean;
  readonly reasonKey: string | null;
  /** The reason is one the runners page settles (#1734): the link stands under it. */
  readonly leadsToRunners: boolean;
  /** The line above the button: where the run stands. */
  readonly stateKey: string;
  readonly stateParams: Readonly<Record<string, string>>;
}

const KIND_NOT_RUN_REASON = 'orchestration.reason.kindNotRun';

const STATE_KEYS: Readonly<Record<OrchestrationDto['state'], string>> = {
  idle: 'orchestration.state.idle',
  running: 'orchestration.state.running',
  'waiting-owner': 'orchestration.state.waitingOwner',
  stopping: 'orchestration.state.stopping',
};

/**
 * The controls' state (#1042), pure so every branch is a table row in the spec. A failed read with no run shows
 * Start: if a run is on after all, the Worker answers `orchestration-active` and the line says so. Only Start is held
 * back, for «no runner», a runner that runs no team's steps (#1734) or stopped work (#1559) — Stop is server-side and must work whatever the runners do. While a graceful stop is on, the
 * button is the hard «Остановить сейчас» (#1035).
 */
export function controlsViewOf(input: ControlsInput): ControlsView {
  const { status, run, availability, isRefused, offReason, isPending } = input;
  const isLoading = status === 'idle' || status === 'loading';
  const action: ControlsAction =
    run === null || run.state === 'idle' ? 'start' : run.state === 'stopping' ? 'stop-now' : 'stop';
  const params = {
    steps: String(run?.steps ?? 0),
    step: String(run?.steps ?? 0),
    max: String(ORCHESTRATE_MAX_STEPS),
  };
  // #1035: a run waiting for the owner says why, in the words of its Needs-you row.
  const waitKey = run === null || run.waitReason === null ? null : WAIT_KEYS[run.waitReason];
  const isStoppedMidRun = offReason !== null && run !== null && run.state !== 'idle';
  const stateKey = isLoading
    ? 'orchestration.state.loading'
    : run === null
      ? 'orchestration.state.unknown'
      : isStoppedMidRun
        ? 'stop.off.run'
        : (waitKey ?? STATE_KEYS[run.state]);
  const reasonKey =
    action !== 'start'
      ? null
      : (offReason ??
        (availability === 'none' ? 'orchestration.reason.noRunner' : isRefused ? KIND_NOT_RUN_REASON : null));
  return {
    action,
    isBusy: isLoading || isPending,
    isOff: isLoading || isPending || reasonKey !== null,
    reasonKey,
    leadsToRunners: reasonKey === KIND_NOT_RUN_REASON,
    stateKey,
    stateParams: params,
  };
}
