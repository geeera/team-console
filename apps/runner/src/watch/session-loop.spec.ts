import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { JobEventInput, JobWatchDto } from '@shared/contracts';
import type { ExitStatus, RunningJob } from '../backends/backend';
import { FakeClock, until } from '../testing/fake-clock';
import { HANDOFF_PROMPT, RESTART_LINE, SILENT_PROMPT, STALL_PROMPT } from './prompts';
import {
  JobWatch,
  runSessions,
  type SessionLaunch,
  type SessionLoopDeps,
  type SessionPlan,
  type SessionsOutcome,
} from './session-loop';

/**
 * `runSessions` on its own (#1320 S1 and S2): each launch gets a scripted process whose stream-json lines a case writes,
 * and the loop's kill ends it as `backend.kill` would. Both reducers (context, stall) and every way a session ends —
 * finish, handoff, nudge, escalate — are driven here without a CLI, a sandbox or a wall clock.
 */

const MINUTE = 60_000;
const SESSION = '0b6f2a52-6c1e-4d0e-9a3b-2f1c8d7e6a51';

class ScriptedProcess implements RunningJob {
  readonly pid = 4242;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly exited: Promise<ExitStatus>;
  private resolveExit: (status: ExitStatus) => void = () => undefined;
  private ended = false;

  constructor() {
    this.exited = new Promise<ExitStatus>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  line(value: Record<string, unknown>): void {
    if (!this.ended) {
      this.stdout.write(`${JSON.stringify({ session_id: SESSION, ...value })}\n`);
    }
  }

  exit(exitCode: number | null = 0, signal: NodeJS.Signals | null = null): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    this.stdout.end();
    this.stderr.end();
    this.resolveExit({ exitCode, signal });
  }
}

const init = { type: 'system', subtype: 'init' };
const assistant = (id: string, tokens: number, content: unknown[]) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: {
    id,
    content,
    usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens - 10 },
  },
});
const text = (value: string) => [{ type: 'text', text: value }];
const toolUse = [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }];
const toolResult = {
  type: 'user',
  parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] },
};
const result = (value: string, extra: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: value,
  total_cost_usd: 0.01,
  num_turns: 1,
  ...extra,
});

/** What one launch does with its process; `undefined` leaves it running until the loop kills it. */
type Script = (process: ScriptedProcess) => void;

interface Harness {
  readonly launches: SessionLaunch[];
  readonly kills: number[];
  readonly events: JobEventInput[];
  readonly reports: JobWatchDto[];
  readonly clock: FakeClock;
  readonly stop: () => void;
  readonly run: () => Promise<SessionsOutcome>;
  /** The process of the newest launch. */
  readonly current: () => ScriptedProcess | undefined;
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'session-loop-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function harness(
  scripts: readonly Script[],
  plan: Partial<SessionPlan> = {},
  clock = new FakeClock(10 * MINUTE),
): Harness {
  const launches: SessionLaunch[] = [];
  const kills: number[] = [];
  const events: JobEventInput[] = [];
  const reports: JobWatchDto[] = [];
  const processes: ScriptedProcess[] = [];
  const stopping = new AbortController();
  const deps: SessionLoopDeps = {
    launch: async (session) => {
      launches.push(session);
      const process = new ScriptedProcess();
      processes.push(process);
      const script = scripts[launches.length - 1];
      // After the loop attached its reader, as a real process prints after its spawn.
      setImmediate(() => script?.(process));
      return process;
    },
    kill: async (running) => {
      kills.push(launches.length);
      (running as ScriptedProcess).exit(null, 'SIGTERM');
    },
    push: (...pushed) => events.push(...pushed),
    report: (watch) => reports.push(watch),
    stopped: () => stopping.signal.aborted,
    stopSignal: stopping.signal,
    reportError: (error) => {
      throw error;
    },
    now: clock.now,
    armTimer: clock.arm,
    limitStreak: 0,
  };
  const fullPlan: SessionPlan = {
    prompt: 'Run the product-team skill `orchestrate`.',
    maxTurns: 40,
    limit: 50_000,
    maxRestarts: 3,
    canRestart: true,
    handoffFile: join(dir, 'handoff.md'),
    job: { kind: 'orchestrate', attempt: 1, items: [] },
    startedAt: clock.now(),
    stall: { silentMinutes: 10, stallMinutes: 20, maxNudges: 2 },
    ...plan,
  };
  return {
    launches,
    kills,
    events,
    reports,
    clock,
    stop: () => stopping.abort(),
    run: () => runSessions(fullPlan, deps, new JobWatch(fullPlan.limit, clock.now)),
    current: () => processes.at(-1),
  };
}

const watchNotices = (events: readonly JobEventInput[]) =>
  events.filter((event) => event.kind === 'notice' && 'watch' in event.payload).map((event) => event.payload);
const statesOf = (reports: readonly JobWatchDto[]): string[] =>
  reports.map((report) => report.state).filter((state, at, all) => at === 0 || all[at - 1] !== state);

/** A session that finished its turn with the `next:` line. */
const finishes: Script = (process) => {
  process.line(init);
  process.line(result('Done.\nnext: done'));
  process.exit();
};
/** A turn that ends without the line. */
const noMarker: Script = (process) => {
  process.line(init);
  process.line(result('Waiting for CI.'));
  process.exit();
};
/** A handoff turn that writes a complete handoff. */
const handsOff: Script = (process) => {
  process.line(init);
  process.line(result('## Scope and status\nworking\n\nhandoff: complete'));
  process.exit();
};

describe('runSessions: the context reducer (#1320 S1)', () => {
  it('kills at a main-loop tool result, hands off and starts a fresh session', async () => {
    const run = harness([
      (process) => {
        process.line(init);
        process.line(assistant('msg_1', 60_000, toolUse));
        process.line(toolResult);
      },
      handsOff,
      finishes,
    ]);

    const outcome = await run.run();

    expect(run.kills).toEqual([1]);
    expect(run.launches.map((launch) => launch.prompt)).toEqual([
      'Run the product-team skill `orchestrate`.',
      HANDOFF_PROMPT,
      `Run the product-team skill \`orchestrate\`.\n${RESTART_LINE}`,
    ]);
    expect(run.launches[1]?.resume).toBe(SESSION);
    await expect(readFile(join(dir, 'handoff.md'), 'utf8')).resolves.toContain('handoff: complete');
    expect(outcome.metrics).toMatchObject({ restarts: 1, sessions: 2 });
    expect(outcome.escalated).toBeNull();
    expect(statesOf(run.reports)).toEqual(['ok', 'near-limit', 'handoff', 'restarting', 'ok']);
  });

  it('without tool-result lines, kills at the next main-loop message that asks for no tool (S1 follow-up)', async () => {
    const run = harness([
      (process) => {
        process.line(init);
        process.line(assistant('msg_1', 60_000, toolUse));
        // Another tool call: a tool is about to run, so this is no boundary.
        process.line(assistant('msg_2', 61_000, toolUse));
        process.line(assistant('msg_3', 62_000, text('the tool returned')));
      },
      handsOff,
      finishes,
    ]);

    await run.run();

    expect(run.kills).toEqual([1]);
    expect(run.launches).toHaveLength(3);
    expect(run.launches[1]?.prompt).toBe(HANDOFF_PROMPT);
  });

  it('never kills on the line that arms it, even when that line asks for no tool', async () => {
    const run = harness([
      (process) => {
        process.line(init);
        process.line(assistant('msg_1', 60_000, text('over the limit while writing the final message')));
        process.line(result('Done.\nnext: done'));
        process.exit();
      },
    ]);

    const outcome = await run.run();

    expect(run.kills).toEqual([]);
    expect(run.launches).toHaveLength(1);
    expect(outcome.result?.text).toBe('Done.\nnext: done');
  });

  it('a subagent’s text-only message is no boundary', async () => {
    const run = harness([
      (process) => {
        process.line(init);
        process.line(assistant('msg_1', 60_000, toolUse));
        process.line({
          type: 'assistant',
          parent_tool_use_id: 'toolu_1',
          message: { id: 'msg_sub', content: text('subagent at work') },
        });
        process.line(result('Done.\nnext: done'));
        process.exit();
      },
    ]);

    await run.run();

    expect(run.kills).toEqual([]);
    expect(run.launches).toHaveLength(1);
  });
});

describe('runSessions: the stall reducer (#1320 S2)', () => {
  it('finishes a session that wrote its marker: no nudge, no stall metrics', async () => {
    const run = harness([finishes]);

    const outcome = await run.run();

    expect(run.launches).toHaveLength(1);
    expect(outcome.metrics).not.toHaveProperty('stall');
    expect(outcome.escalated).toBeNull();
    expect(watchNotices(run.events)).toEqual([]);
  });

  it('nudges a turn without its marker after the backoff, resuming the session with STALL_PROMPT', async () => {
    const run = harness([noMarker, finishes]);

    const outcome = await run.run();

    expect(run.launches[1]).toEqual({ prompt: STALL_PROMPT, maxTurns: 3, resume: SESSION });
    expect(run.clock.armed.filter((ms) => ms < 10 * MINUTE)).toEqual([2 * MINUTE]);
    expect(outcome.metrics).toMatchObject({ stall: 'nudged', nudges: 1 });
    expect(outcome.escalated).toBeNull();
    expect(statesOf(run.reports)).toEqual(['ok', 'nudged']);
  });

  it('escalates once the nudges are spent: the last result stays the job’s', async () => {
    const run = harness([noMarker, noMarker, noMarker]);

    const outcome = await run.run();

    expect(run.launches).toHaveLength(3);
    expect(outcome.result?.text).toBe('Waiting for CI.');
    expect(outcome.escalated).toBe('no-marker');
    expect(outcome.metrics).toMatchObject({ stall: 'escalated', nudges: 2 });
    expect(watchNotices(run.events).at(-1)).toEqual({ watch: 'escalated', reason: 'no-marker', nudges: 2 });
    expect(run.reports.at(-1)).toMatchObject({ state: 'escalated', nudges: 2 });
  });

  it('escalates at once with maxNudges 0', async () => {
    const run = harness([noMarker], { stall: { silentMinutes: 10, stallMinutes: 20, maxNudges: 0 } });

    const outcome = await run.run();

    expect(run.launches).toHaveLength(1);
    expect(outcome).toMatchObject({ escalated: 'no-marker', metrics: { stall: 'escalated', nudges: 0 } });
  });

  it.each(['task', 'review', 'slot-dev'])('never judges a %s by a marker', async (kind) => {
    const run = harness([noMarker], { job: { kind, attempt: 1, items: [] } });

    const outcome = await run.run();

    expect(run.launches).toHaveLength(1);
    expect(outcome.escalated).toBeNull();
  });

  it('finishes an error result as it is: a failure, not a stall', async () => {
    const run = harness([
      (process) => {
        process.line(init);
        process.line(result('boom', { is_error: true }));
        process.exit(1);
      },
    ]);

    const outcome = await run.run();

    expect(run.launches).toHaveLength(1);
    expect(outcome.escalated).toBeNull();
    expect(outcome.status.exitCode).toBe(1);
  });

  it('escalates instead of nudging where no resume is possible: container, or no session id', async () => {
    const container = harness([noMarker], { canRestart: false });
    await expect(container.run()).resolves.toMatchObject({ escalated: 'no-marker' });
    expect(container.launches).toHaveLength(1);
    expect(watchNotices(container.events)).toContainEqual({
      watch: 'restart-unavailable',
      reason: 'backend',
    });

    const anonymous = harness([
      (process) => {
        process.stdout.write(`${JSON.stringify(result('Waiting for CI.'))}\n`);
        process.exit();
      },
    ]);
    await expect(anonymous.run()).resolves.toMatchObject({ escalated: 'no-marker' });
    expect(watchNotices(anonymous.events)).toContainEqual({
      watch: 'restart-unavailable',
      reason: 'session-id',
    });
  });

  it('a Stop during the backoff ends the loop with no nudge', async () => {
    const run = harness([noMarker], {}, new FakeClock());

    const running = run.run();
    await until(() => run.clock.pending > 0 && run.reports.some((report) => report.state === 'nudged'));
    run.stop();
    const outcome = await running;

    expect(run.launches).toHaveLength(1);
    expect(outcome.metrics).toMatchObject({ stall: 'nudged', nudges: 1 });
  });

  it('reports a silence, kills at the stall and resumes with SILENT_PROMPT under the role’s turn limit', async () => {
    const run = harness(
      [
        (process) => {
          process.line(init);
          process.line(assistant('msg_1', 1_000, text('running the suite')));
        },
        finishes,
      ],
      {},
      new FakeClock(),
    );

    const running = run.run();
    await until(() => run.reports.length > 0 && run.clock.pending > 0);
    await until(() => run.events.some((event) => event.payload['line'] === 'running the suite'));
    run.clock.advance(10 * MINUTE);
    expect(watchNotices(run.events)).toEqual([{ watch: 'silent', seconds: 600 }]);
    expect(run.reports.at(-1)).toMatchObject({ state: 'silent', silentForSeconds: 600 });
    expect(run.kills).toEqual([]);
    run.clock.advance(10 * MINUTE);
    const outcome = await running;

    expect(run.kills).toEqual([1]);
    expect(run.launches[1]).toEqual({ prompt: SILENT_PROMPT, maxTurns: 40, resume: SESSION });
    expect(watchNotices(run.events)).toContainEqual({
      watch: 'nudge',
      n: 1,
      reason: 'silent',
      backoffSeconds: 0,
    });
    expect(outcome.metrics).toMatchObject({ stall: 'nudged', nudges: 1 });
  });

  it('a line after the silence notice clears it: no kill at the old stall time', async () => {
    const run = harness(
      [
        (process) => {
          process.line(init);
        },
      ],
      {},
      new FakeClock(),
    );

    const running = run.run();
    await until(() => run.clock.pending > 0 && run.events.length > 0);
    run.clock.advance(10 * MINUTE);
    expect(run.reports.at(-1)?.state).toBe('silent');
    run.current()?.line(assistant('msg_1', 1_000, text('back again')));
    await until(() => run.reports.at(-1)?.state === 'ok');
    expect(run.reports.at(-1)?.silentForSeconds).toBeNull();
    run.clock.advance(10 * MINUTE);
    expect(run.kills).toEqual([]);
    run.current()?.line(result('Done.\nnext: done'));
    run.current()?.exit();
    await running;
    expect(run.kills).toEqual([]);
  });

  it('kills a silent session as an escalation when no nudge is left', async () => {
    const run = harness(
      [(process) => process.line(init)],
      { stall: { silentMinutes: 10, stallMinutes: 20, maxNudges: 0 } },
      new FakeClock(),
    );

    const running = run.run();
    await until(() => run.clock.pending > 0 && run.events.length > 0);
    run.clock.advance(20 * MINUTE);
    const outcome = await running;

    expect(run.kills).toEqual([1]);
    expect(run.launches).toHaveLength(1);
    expect(outcome).toMatchObject({
      escalated: 'silent',
      result: null,
      metrics: { stall: 'escalated', nudges: 0 },
    });
  });

  it('never judges silence after the turn’s result: the process waits on background work', async () => {
    const run = harness(
      [
        (process) => {
          process.line(init);
          process.line(result('Done.\nnext: done'));
        },
      ],
      {},
      new FakeClock(),
    );

    const running = run.run();
    await until(() => run.events.length > 0 && run.clock.pending > 0);
    run.clock.advance(30 * MINUTE);
    expect(run.kills).toEqual([]);
    expect(watchNotices(run.events)).toEqual([]);
    run.current()?.exit();
    await running;
  });

  it('on container reports a silence and never kills (D6)', async () => {
    const run = harness([(process) => process.line(init)], { canRestart: false }, new FakeClock());

    const running = run.run();
    await until(() => run.clock.pending > 0 && run.events.length > 0);
    run.clock.advance(10 * MINUTE);
    run.clock.advance(10 * MINUTE);
    expect(run.kills).toEqual([]);
    expect(watchNotices(run.events)).toEqual([
      { watch: 'silent', seconds: 600 },
      { watch: 'restart-unavailable', reason: 'backend' },
    ]);
    run.current()?.exit();
    await running;
  });
});

describe('runSessions: usage by model (#1562)', () => {
  const OTHER = '7c1f0e9a-3b52-4f6d-8a10-5d2e9b4c6f33';
  const usage = (costUSD: number, inputTokens: number) => ({
    costUSD,
    inputTokens,
    outputTokens: 1,
    cacheReadInputTokens: 100,
    cacheCreationInputTokens: 0,
  });
  /** Work, then a handoff turn that resumes it, then a fresh session: the shape of one context restart. */
  const restarted = (handoff: Record<string, unknown>, fresh: Record<string, unknown>): readonly Script[] => [
    (process) => {
      process.line(init);
      process.line(assistant('msg_1', 60_000, toolUse));
      process.line(toolResult);
    },
    (process) => {
      process.line(result('## Scope and status\nworking\n\nhandoff: complete', handoff));
      process.exit();
    },
    (process) => {
      process.line({ ...result('Done.\nnext: done', fresh), session_id: OTHER });
      process.exit();
    },
  ];

  it('adds up the sessions’ last results per model', async () => {
    const run = harness(
      restarted(
        { modelUsage: { opus: usage(0.1, 10), sonnet: usage(0.01, 5) } },
        { modelUsage: { opus: usage(0.2, 20) } },
      ),
    );

    const { metrics } = await run.run();

    expect(metrics['modelUsage']).toEqual([
      { model: 'opus', usd: 0.3, tokens: { input: 30, output: 2, cacheRead: 200, cacheWrite: 0 } },
      { model: 'sonnet', usd: 0.01, tokens: { input: 5, output: 1, cacheRead: 100, cacheWrite: 0 } },
    ]);
  });

  it('counts a resumed session once: its last result holds the earlier spend', async () => {
    const run = harness([
      (process) => {
        process.line(result('Waiting for CI.', { modelUsage: { opus: usage(0.1, 10) } }));
        process.exit();
      },
      (process) => {
        process.line(result('Done.\nnext: done', { modelUsage: { opus: usage(0.15, 14) } }));
        process.exit();
      },
    ]);

    const { metrics } = await run.run();

    expect(metrics['modelUsage']).toEqual([
      { model: 'opus', usd: 0.15, tokens: { input: 14, output: 1, cacheRead: 100, cacheWrite: 0 } },
    ]);
  });

  it('reports no split when one session gave none, since the rest would understate it', async () => {
    const run = harness(restarted({}, { modelUsage: { opus: usage(0.2, 20) } }));

    const { metrics } = await run.run();

    expect(metrics).not.toHaveProperty('modelUsage');
  });
});
