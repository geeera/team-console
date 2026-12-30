import { PassThrough } from 'node:stream';
import type { ClaimRunnerInput, JobEventInput } from '@shared/contracts';
import { NoneBackend } from '../backends/none';
import type { LaunchSpec, RunningJob, RunningProcess, Sandbox } from '../backends/backend';
import { loadRunnerState } from '../budget/state';
import type { ClaimOutcome } from '../client/runner-client';
import { jobFixture, sentinels } from '../testing/fake-console';
import { SCENARIO, makeRunnerHome, recordingConsole, runnerConfigFor } from '../testing/job-fixture';
import { specLaunchControls } from '../testing/launch-controls';
import { runLoop, stateAfter, type LoopDeps } from './loop';
import { Slots } from './slots';

/** ADR 0014 S1a: the loop with several slots. Two `none` backends on one home stand in for two job users. */

const FIRST = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const SECOND = '01JBBBBBBBBBBBBBBBBBBBBBBB';

describe('the loop with two slots', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let logs: string[];
  let shutdown: AbortController;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    logs = [];
    shutdown = new AbortController();
  });

  afterEach(async () => {
    await fixture.done();
  });

  /** Tells when its job's CLI runs, so a spec acts on a job that is really under way. */
  class Slot extends NoneBackend {
    readonly preflights: string[][] = [];
    launched = 0;

    constructor(private readonly onLaunch: () => void = () => undefined) {
      super(fixture.home);
    }

    override async preflight(keep?: ReadonlySet<string>): Promise<void> {
      this.preflights.push([...(keep ?? [])]);
      await super.preflight(keep);
    }

    override async launch(sandbox: Sandbox, spec: LaunchSpec): Promise<RunningJob> {
      const running = await super.launch(sandbox, spec);
      this.launched += 1;
      this.onLaunch();
      return running;
    }
  }

  /** Its job's CLI says one last thing, a limit reading, as it is killed. */
  class TalkativeSlot extends Slot {
    private readonly output = new PassThrough();

    override async launch(sandbox: Sandbox, spec: LaunchSpec): Promise<RunningJob> {
      const running = await super.launch(sandbox, spec);
      running.stdout.pipe(this.output);
      return { ...running, stdout: this.output };
    }

    override async kill(running: RunningProcess): Promise<void> {
      this.output.write(
        `${JSON.stringify({
          type: 'rate_limit_event',
          rate_limit_info: {
            status: 'allowed',
            resetsAt: 1_798_600_000,
            rateLimitType: 'five_hour',
            utilization: 0.5,
          },
        })}\n`,
      );
      await super.kill(running);
    }
  }

  const jobOf = (id: string, scenario: number): ClaimOutcome => ({
    kind: 'job',
    job: { ...jobFixture({ items: [scenario], maxMinutes: 5 }), id },
    jobToken: `${sentinels.jobToken.slice(0, -1)}${id === FIRST ? 'A' : 'B'}`,
    leaseSeconds: 300,
  });

  /** Answers the claims in order; the last answer is `idle`, and `onDry` runs with it. */
  function consoleOf(answers: (() => ClaimOutcome | Promise<ClaimOutcome>)[], onDry: () => void) {
    const claims: (ClaimRunnerInput | undefined)[] = [];
    const finished: [string, string, unknown][] = [];
    const sent: [string, JobEventInput][] = [];
    const base = recordingConsole();
    return {
      claims,
      finished,
      sent,
      client: Object.assign(base, {
        claim: async (input?: ClaimRunnerInput): Promise<ClaimOutcome> => {
          claims.push(input);
          const next = answers.shift();
          if (next === undefined) {
            onDry();
            return { kind: 'idle', retryAfterSeconds: 60 };
          }
          return await next();
        },
        events: async (jobId: string, events: readonly JobEventInput[]) => {
          sent.push(...events.map((event): [string, JobEventInput] => [jobId, event]));
          return { lastSeq: sent.length, capped: false };
        },
        finish: async (jobId: string, input: { result: string; metrics: Record<string, unknown> }) => {
          finished.push([jobId, input.result, input.metrics['reason']]);
        },
      }),
    };
  }

  const depsFor = (
    client: LoopDeps['client'],
    slots: LoopDeps['slots'],
    overrides: Partial<LoopDeps> = {},
  ): LoopDeps => ({
    home: fixture.home,
    config: runnerConfigFor(fixture.repo),
    client,
    slots,
    sourceEnv: { PATH: process.env['PATH'] },
    log: (line) => logs.push(line),
    now: () => new Date(),
    shutdown: shutdown.signal,
    timing: { flushMs: 20 },
    launchControls: specLaunchControls(fixture.root),
    ...overrides,
  });

  it('claims again while a job runs, asks for no check then, and a stop ends both jobs', async () => {
    let live = 0;
    const bothRun = (): void => {
      live += 1;
      if (live === 2) {
        shutdown.abort();
      }
    };
    const slots = [new Slot(bothRun), new Slot(bothRun)];
    const { client, claims, finished } = consoleOf(
      [() => jobOf(FIRST, SCENARIO.hang), () => jobOf(SECOND, SCENARIO.hang)],
      () => undefined,
    );
    expect(await runLoop('loop', depsFor(client, slots))).toBe('shutdown');

    expect(slots.map((slot) => slot.launched)).toEqual([1, 1]);
    expect(claims.map((claim) => claim?.checks)).toEqual([['smoke'], undefined]);
    // Every slot is cleared before the first claim; later a slot leaves the running job's folder alone.
    expect(slots.map((slot) => slot.preflights)).toEqual([[[]], [[], [FIRST]]]);
    expect(finished.sort()).toEqual([
      [FIRST, 'failed', 'runner-shutdown'],
      [SECOND, 'failed', 'runner-shutdown'],
    ]);
  }, 60_000);

  it('ends an attempt completely and silently before it starts the newer one at the same job', async () => {
    let firstRuns: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      firstRuns = resolve;
    });
    const slots = [new TalkativeSlot(() => firstRuns()), new Slot()];
    const { client, finished, sent } = consoleOf(
      [
        () => jobOf(FIRST, SCENARIO.hang),
        async () => {
          await running;
          return jobOf(FIRST, SCENARIO.ok);
        },
      ],
      () => undefined,
    );
    client.finish = async (jobId, input) => {
      finished.push([jobId, input.result, input.metrics['reason']]);
      shutdown.abort();
    };
    const { heartbeat } = client;
    client.heartbeat = async (...args) => {
      logs.push('beat');
      return await heartbeat(...args);
    };
    await runLoop('loop', depsFor(client, slots));

    expect(slots.map((slot) => slot.launched)).toEqual([1, 1]);
    expect(finished).toEqual([[FIRST, 'finished', undefined]]);
    expect(sent.filter(([, event]) => event.kind === 'started')).toHaveLength(2);
    // Its last words reach the runner, which asks for a beat with every new reading; none is sent for this attempt.
    expect(logs.some((line) => line.includes('first rate_limit_event shape'))).toBe(true);
    const handedOut = logs.findIndex((line) => line.includes('was handed out again'));
    const ended = logs.findIndex((line) => line === `job ${FIRST}: failed (superseded)`);
    expect(handedOut).toBeGreaterThan(-1);
    expect(ended).toBeGreaterThan(handedOut);
    expect(logs.slice(handedOut, ended)).not.toContain('beat');
    expect(logs.slice(ended).some((line) => line === `job ${FIRST}: finished`)).toBe(true);
  }, 60_000);

  it('takes a slot whose host is not ready out of service and goes on with the other', async () => {
    const broken = new Slot();
    broken.preflight = async () => {
      throw new Error('a process of its user remains');
    };
    const healthy = new Slot();
    const { client, finished } = consoleOf(
      [() => jobOf(FIRST, SCENARIO.ok), () => jobOf(SECOND, SCENARIO.ok)],
      () => shutdown.abort(),
    );
    expect(await runLoop('loop', depsFor(client, [broken, healthy], { sleep: async () => undefined }))).toBe(
      'shutdown',
    );
    expect(finished.map(([jobId, result]) => [jobId, result])).toEqual([
      [FIRST, 'finished'],
      [SECOND, 'finished'],
    ]);
    expect(broken.launched).toBe(0);
    expect(logs).toContain(
      'slot 1 takes no more jobs until the runner starts again: a process of its user remains',
    );
  }, 60_000);

  it('ends with the reason, claiming nothing, when no slot is ready', async () => {
    const broken = (): Slot =>
      Object.assign(new Slot(), {
        preflight: async () => {
          throw new Error('no such user');
        },
      });
    const { client, claims } = consoleOf([], () => undefined);
    await expect(runLoop('loop', depsFor(client, [broken(), broken()]))).rejects.toThrow('no such user');
    await expect(runLoop('loop', depsFor(client, [broken()]))).rejects.toThrow('no such user');
    expect(claims).toEqual([]);
  });

  it('claims nothing more while an update waits, and installs it once the running job has ended', async () => {
    const asked: boolean[] = [];
    const { client, claims, finished } = consoleOf([() => jobOf(FIRST, SCENARIO.ok)], () => undefined);
    const end = await runLoop(
      'loop',
      depsFor(client, [new Slot(), new Slot()], {
        beforeClaim: async (isIdle) => {
          asked.push(isIdle);
          return asked.length > 1;
        },
      }),
    );
    expect(end).toBe('updated');
    expect(asked).toEqual([true, false, true]);
    expect(claims).toHaveLength(1);
    expect(finished).toEqual([[FIRST, 'finished', undefined]]);
  }, 60_000);

  it('stops the running job before it fails on an error of its own', async () => {
    let runs: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      runs = resolve;
    });
    let calls = 0;
    const { client, finished } = consoleOf([() => jobOf(FIRST, SCENARIO.hang)], () => undefined);
    const failing = runLoop(
      'loop',
      depsFor(client, [new Slot(() => runs()), new Slot()], {
        beforeClaim: async () => {
          calls += 1;
          if (calls > 1) {
            await running;
            throw new Error('unexpected');
          }
          return false;
        },
      }),
    );
    await expect(failing).rejects.toThrow('unexpected');
    expect(finished).toEqual([[FIRST, 'failed', 'runner-shutdown']]);
  }, 60_000);

  it('leaves the pause a job announced on the console when the job beside it ends first', async () => {
    let announced: () => void = () => undefined;
    const isAnnounced = new Promise<void>((resolve) => {
      announced = resolve;
    });
    let claimedAgain: () => void = () => undefined;
    const isClaimedAgain = new Promise<void>((resolve) => {
      claimedAgain = resolve;
    });
    const { client } = consoleOf(
      [
        () => jobOf(FIRST, SCENARIO.usageLimit),
        async () => {
          await isAnnounced;
          return jobOf(SECOND, SCENARIO.ok);
        },
      ],
      () => claimedAgain(),
    );
    const { pause } = client;
    client.pause = async (input) => {
      await pause(input);
      announced();
    };
    client.finish = async (jobId) => {
      if (jobId === FIRST) {
        await isClaimedAgain;
        shutdown.abort();
      }
    };
    await runLoop('loop', depsFor(client, [new Slot(), new Slot()]));
    expect(client.pauses).toEqual([expect.objectContaining({ reason: 'usage-limit' })]);
  }, 60_000);

  it('counts one pause when two jobs meet the usage limit together', async () => {
    const { client } = consoleOf(
      [() => jobOf(FIRST, SCENARIO.usageLimit), () => jobOf(SECOND, SCENARIO.usageLimit)],
      () => undefined,
    );
    const end = await runLoop(
      'loop',
      depsFor(client, [new Slot(), new Slot()], {
        sleep: async () => {
          shutdown.abort();
        },
      }),
    );
    expect(end).toBe('shutdown');
    expect(await loadRunnerState(fixture.home)).toMatchObject({
      pause: { reason: 'usage-limit' },
      limitStreak: 1,
    });
  }, 60_000);
});

describe('Slots', () => {
  it('refuses two slots of the user backend while they would share one job user', () => {
    const user = () => Object.assign(new NoneBackend('/nowhere'), { kind: 'user' as const });
    expect(() => new Slots([user(), user()], () => undefined)).toThrow('the user backend runs one slot');
    expect(() => new Slots([user()], () => undefined)).not.toThrow();
  });
});

describe('the state after a job that ended during a pause', () => {
  const pause = { reason: 'usage-limit', until: '2026-12-29T12:00:00.000Z' } as const;
  const state = { schema: 1, pause, limitStreak: 2 } as const;

  it('keeps the pause whatever the job’s result', () => {
    expect(stateAfter(state, { result: 'finished', reason: null, limit: null })).toEqual(state);
    expect(stateAfter(state, { result: 'failed', reason: 'exit', limit: null })).toEqual(state);
  });

  it('only lengthens it for a later limit, without counting it again', () => {
    const limitAt = (retryAt: string) =>
      stateAfter(state, { result: 'failed', reason: 'rate-limit', limit: { reason: 'rate-limit', retryAt } });
    expect(limitAt('2026-12-29T11:00:00.000Z')).toEqual(state);
    expect(limitAt('2026-12-29T13:00:00.000Z')).toEqual({
      schema: 1,
      pause: { reason: 'rate-limit', until: '2026-12-29T13:00:00.000Z' },
      limitStreak: 2,
    });
  });
});
