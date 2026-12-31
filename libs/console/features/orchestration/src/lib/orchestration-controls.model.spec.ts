import { idleOrchestrationFixture, runningOrchestrationFixture } from '@console/entities/orchestration';
import { controlsViewOf, type ControlsInput } from './orchestration-controls.model';
import type { OrchestrationDto } from '@shared/contracts';

const base: ControlsInput = {
  status: 'ready',
  run: idleOrchestrationFixture(),
  availability: 'ready',
  isRefused: false,
  offReason: null,
  isPending: false,
};

describe('controlsViewOf', () => {
  it('offers Start with no run', () => {
    expect(controlsViewOf(base)).toEqual({
      action: 'start',
      isBusy: false,
      isOff: false,
      reasonKey: null,
      leadsToRunners: false,
      stateKey: 'orchestration.state.idle',
      stateParams: { steps: '0', step: '0', max: '20' },
    });
  });

  it.each<readonly [string, OrchestrationDto, string]>([
    ['running', runningOrchestrationFixture({ steps: 3 }), 'orchestration.state.running'],
    // #1035: a wait says why, in the words of its Needs-you row.
    ...(
      [
        ['owner', 'orchestration.wait.owner'],
        ['next-missing', 'orchestration.wait.nextMissing'],
        ['step-lost', 'orchestration.wait.stepLost'],
        ['step-cancelled', 'orchestration.wait.stepCancelled'],
        ['item-not-workable', 'orchestration.wait.itemNotWorkable'],
        ['kind-not-run', 'orchestration.wait.kindNotRun'],
      ] as const
    ).map(
      ([waitReason, key]) =>
        [
          `waiting for the owner (${waitReason})`,
          runningOrchestrationFixture({ state: 'waiting-owner', liveStepId: null, steps: 3, waitReason }),
          key,
        ] as const,
    ),
  ])('offers Stop while the run is %s, with its step count', (_name, run, stateKey) => {
    const view = controlsViewOf({ ...base, run });
    expect(view.action).toBe('stop');
    expect(view.isOff).toBe(false);
    expect(view.stateKey).toBe(stateKey);
    expect(view.stateParams).toEqual({ steps: '3', step: '3', max: '20' });
  });

  it('offers «Остановить сейчас» while a graceful stop is on (#1035)', () => {
    const view = controlsViewOf({ ...base, run: runningOrchestrationFixture({ state: 'stopping' }) });
    expect(view.action).toBe('stop-now');
    expect(view.isOff).toBe(false);
    expect(view.stateKey).toBe('orchestration.state.stopping');
  });

  it('holds Start with a visible reason when no runner serves the project', () => {
    const view = controlsViewOf({ ...base, availability: 'none' });
    expect(view.isOff).toBe(true);
    expect(view.reasonKey).toBe('orchestration.reason.noRunner');
  });

  it('holds Start, and never Stop, while the connected runner runs no team steps (#1734)', () => {
    const start = controlsViewOf({ ...base, isRefused: true });
    expect(start.isOff).toBe(true);
    expect(start.reasonKey).toBe('orchestration.reason.kindNotRun');
    expect(start.leadsToRunners).toBe(true);
    const stop = controlsViewOf({ ...base, isRefused: true, run: runningOrchestrationFixture() });
    expect(stop).toMatchObject({ action: 'stop', isOff: false, reasonKey: null });
  });

  it('never holds Stop for no runner: Stop is server-side', () => {
    const view = controlsViewOf({ ...base, run: runningOrchestrationFixture(), availability: 'none' });
    expect(view.action).toBe('stop');
    expect(view.isOff).toBe(false);
    expect(view.reasonKey).toBeNull();
  });

  it.each(['offline', 'paused', 'team-paused', null] as const)(
    'keeps Start pressable with availability %s: the job waits, or the Worker words the refusal',
    (availability) => {
      const view = controlsViewOf({ ...base, availability });
      expect(view.isOff).toBe(false);
      expect(view.reasonKey).toBeNull();
    },
  );

  it('is busy and off while the first read is on its way', () => {
    const view = controlsViewOf({ ...base, status: 'loading', run: null });
    expect(view).toMatchObject({ action: 'start', isBusy: true, isOff: true });
    expect(view.stateKey).toBe('orchestration.state.loading');
  });

  it('is busy and off while a command is on its way', () => {
    const view = controlsViewOf({ ...base, run: runningOrchestrationFixture(), isPending: true });
    expect(view).toMatchObject({ action: 'stop', isBusy: true, isOff: true });
  });

  it('offers Start after a failed first read, saying the state is unknown', () => {
    const view = controlsViewOf({ ...base, status: 'error', run: null });
    expect(view).toMatchObject({ action: 'start', isBusy: false, isOff: false });
    expect(view.stateKey).toBe('orchestration.state.unknown');
  });

  it('while the account’s work is stopped holds Start back, with that reason before any other', () => {
    const view = controlsViewOf({ ...base, availability: 'none', offReason: 'stop.off.owner' });
    expect(view).toMatchObject({ action: 'start', isOff: true, reasonKey: 'stop.off.owner' });
  });

  it('while it is stopped a run under way waits for the resume, and Stop still ends it for good', () => {
    const run = runningOrchestrationFixture();
    expect(controlsViewOf({ ...base, run, offReason: 'stop.off.owner' })).toMatchObject({
      action: 'stop',
      isOff: false,
      reasonKey: null,
      stateKey: 'stop.off.run',
    });
  });
});
