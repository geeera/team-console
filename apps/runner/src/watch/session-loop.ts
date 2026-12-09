import { createInterface } from 'node:readline';
import {
  JOB_WATCH_VERSION,
  type JobEventInput,
  type JobWatchDto,
  type JobWatchState,
} from '@shared/contracts';
import type { ExitStatus, RunningJob } from '../backends/backend';
import { detectOutcome } from '../budget/detect';
import { EVENT_TEXT_MAX, parseStreamLine, type StreamLine, type StreamResult } from '../claude/stream-json';
import { contextStateOf, initialContextState, type ContextState } from './context-watch';
import {
  fallbackHandoffOf,
  isHandoffComplete,
  sessionHandoffOf,
  writeHandoffFile,
  type FallbackFacts,
} from './handoff';
import { HANDOFF_MAX_TURNS, HANDOFF_PROMPT, RESTART_LINE } from './prompts';
import { CONTEXT_NOTICE_STEP, watchEventOf, type WatchNotice } from './watch-notice';

/**
 * A job's sessions (#1320 S1, architect note §3.1): one `claude -p` process after another in the same sandbox, under
 * the same lease, token and launch controls. A session over its context limit is killed right after a main-loop tool
 * result (no tool is running then), resumed for one turn that writes the state handoff, and replaced by a fresh
 * session whose prompt is the job's own plus `RESTART_LINE`. The decision after each session is one `SessionEnd`; the
 * stall watcher (S2) adds its own kinds there and its reducer beside `contextStateOf` in `observe`.
 *
 * Kills reuse the job's `backend.kill`, and the watcher only acts where a resume can find the transcript (`user`, and
 * `none` in fixtures): on `container` it reports and never kills (owner decision D6).
 */

const STREAM_DRAIN_MS = 2_000;
const TEXT_TAIL = 50;
const TOOL_TAIL = 10;
/** The handoff turn writes one message; past this it is killed and the runner's fallback is written instead. */
export const HANDOFF_TURN_MS = 10 * 60_000;

export interface SessionLaunch {
  readonly prompt: string;
  readonly maxTurns?: number | undefined;
  readonly resume?: string | undefined;
}

export interface SessionPlan {
  /** The job's prompt (`promptOf`), unchanged on every session so its prefix stays cache-stable. */
  readonly prompt: string;
  /** The role's turn limit; the handoff turn has its own. */
  readonly maxTurns?: number | undefined;
  readonly limit: number;
  readonly maxRestarts: number;
  /** Whether this backend may kill and resume (`user`, `none`); otherwise the watcher only reports. */
  readonly canRestart: boolean;
  readonly handoffFile: string;
  /** What the runner's own fallback handoff says about the job. */
  readonly job: Pick<FallbackFacts, 'kind' | 'attempt' | 'items'>;
  readonly startedAt: Date;
  readonly handoffTurnMs?: number;
}

export interface SessionLoopDeps {
  /** Starts one process with the job's launch controls and makes it the job's running process for `stop`. */
  readonly launch: (session: SessionLaunch) => Promise<RunningJob>;
  readonly kill: (running: RunningJob) => Promise<void>;
  readonly push: (...events: JobEventInput[]) => void;
  /** Sends the watch state now (a heartbeat); never throws. */
  readonly report: (watch: JobWatchDto) => void;
  readonly stopped: () => boolean;
  readonly reportError: (error: unknown) => void;
  readonly now: () => Date;
  readonly limitStreak: number;
}

export interface SessionsOutcome {
  readonly status: ExitStatus;
  /** The last process's result: the job's summary, `next` and outcome come from it. */
  readonly result: StreamResult | null;
  readonly texts: readonly string[];
  readonly metrics: Record<string, number>;
}

/** The job-wide watch state the heartbeat reports between transitions. */
export class JobWatch {
  state: JobWatchState = 'ok';
  context: ContextState;
  restarts = 0;
  compactions = 0;
  contextTokensMax = 0;

  constructor(
    readonly limit: number,
    private readonly now: () => Date,
  ) {
    this.context = initialContextState(limit);
  }

  dto(): JobWatchDto {
    return {
      v: JOB_WATCH_VERSION,
      state: this.state,
      contextTokens: this.context.tokens,
      contextLimit: this.limit,
      sessions: this.restarts + 1,
      restarts: this.restarts,
      nudges: 0,
      compactions: this.compactions,
      silentForSeconds: null,
      at: this.now().toISOString(),
    };
  }
}

/**
 * Sums over sessions. A resumed session's `total_cost_usd` already holds its earlier spend, so the cost is each
 * session's last result summed; token counts and turns are per process and sum over every result.
 */
class UsageTotals {
  private readonly lastCost = new Map<string, number>();
  private readonly sums = new Map<string, number>();
  private anonymous = 0;

  add(result: StreamResult | null): void {
    if (result === null) {
      return;
    }
    if (result.costUsd !== null) {
      this.anonymous += 1;
      this.lastCost.set(result.sessionId ?? `anonymous-${String(this.anonymous)}`, result.costUsd);
    }
    for (const [name, value] of Object.entries({
      turns: result.turns,
      durationMs: result.durationMs,
      inputTokens: result.usage?.inputTokens ?? null,
      outputTokens: result.usage?.outputTokens ?? null,
      cacheReadInputTokens: result.usage?.cacheReadInputTokens ?? null,
      cacheCreationInputTokens: result.usage?.cacheCreationInputTokens ?? null,
    })) {
      if (value !== null) {
        this.sums.set(name, (this.sums.get(name) ?? 0) + value);
      }
    }
  }

  metrics(watch: JobWatch): Record<string, number> {
    const metrics: Record<string, number> = {};
    if (this.lastCost.size > 0) {
      // Rounded to the micro-dollar: a float sum must not read as 0.07000000000000001.
      const cost = Math.round([...this.lastCost.values()].reduce((sum, value) => sum + value, 0) * 1e6) / 1e6;
      metrics['costUsd'] = cost;
      metrics['total_cost_usd'] = cost;
    }
    for (const [name, value] of this.sums) {
      metrics[name] = value;
    }
    // A job the watcher never acted on finishes with the metrics it always had; the counts come with a restart or a
    // compaction, which is what the run view shows (S3).
    if (watch.restarts > 0 || watch.compactions > 0) {
      metrics['contextTokensMax'] = watch.contextTokensMax;
      metrics['sessions'] = watch.restarts + 1;
      metrics['restarts'] = watch.restarts;
      metrics['compactions'] = watch.compactions;
    }
    return metrics;
  }
}

interface StreamedProcess {
  readonly status: ExitStatus;
  readonly result: StreamResult | null;
  readonly texts: readonly string[];
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Streams one process until it exits: each parsed stdout line to `onLine`, stderr lines as warn logs. */
async function streamProcess(
  running: RunningJob,
  push: SessionLoopDeps['push'],
  onLine: (parsed: StreamLine) => void,
): Promise<StreamedProcess> {
  let result: StreamResult | null = null;
  const texts: string[] = [];
  const keep = (text: string): void => {
    if (text !== '') {
      texts.push(clip(text, EVENT_TEXT_MAX));
      texts.splice(0, Math.max(0, texts.length - TEXT_TAIL));
    }
  };
  const stdout = createInterface({ input: running.stdout, crlfDelay: Infinity });
  const stderr = createInterface({ input: running.stderr, crlfDelay: Infinity });
  stdout.on('line', (line) => {
    const parsed = parseStreamLine(line);
    keep(parsed.text);
    result = parsed.result ?? result;
    onLine(parsed);
  });
  stderr.on('line', (line) => {
    if (line.trim() !== '') {
      push({ level: 'warn', kind: 'log', payload: { stderr: clip(line, EVENT_TEXT_MAX) } });
      keep(line);
    }
  });
  const drained = Promise.all([
    new Promise<void>((resolve) => stdout.once('close', resolve)),
    new Promise<void>((resolve) => stderr.once('close', resolve)),
  ]);
  const status = await running.exited;
  // A detached child can hold the pipes open; the sandbox sweep ends it, so the wait is bounded.
  await Promise.race([drained, new Promise<void>((resolve) => setTimeout(resolve, STREAM_DRAIN_MS).unref())]);
  stdout.close();
  stderr.close();
  return { status, result, texts };
}

/** How a session ended, as the loop acts on it. S2 adds its nudge here. */
type SessionEnd = { readonly kind: 'finish' } | { readonly kind: 'handoff'; readonly sessionId: string };

interface MainSession extends StreamedProcess {
  readonly end: SessionEnd;
  readonly tools: readonly string[];
}

export async function runSessions(
  plan: SessionPlan,
  deps: SessionLoopDeps,
  watch: JobWatch,
): Promise<SessionsOutcome> {
  const totals = new UsageTotals();
  const once = new Set<WatchNotice['watch'] | 'session-id'>();
  const notice = (payload: WatchNotice): void => deps.push(watchEventOf(payload));
  const transition = (state: JobWatchState): void => {
    watch.state = state;
    deps.report(watch.dto());
  };
  const outcomeOf = (last: StreamedProcess): SessionsOutcome => ({
    status: last.status,
    result: last.result,
    texts: last.texts,
    metrics: totals.metrics(watch),
  });

  let prompt = plan.prompt;
  for (;;) {
    const session = await runMainSession(prompt);
    totals.add(session.result);
    if (deps.stopped() || session.end.kind === 'finish') {
      return outcomeOf(session);
    }

    transition('handoff');
    const handoff = await runHandoffTurn(session.end.sessionId);
    totals.add(handoff.result);
    // A Stop or a lost lease during the handoff turn ends the job: the lease is gone, no fresh session starts.
    if (deps.stopped()) {
      return outcomeOf(handoff);
    }
    const handoffOutcome = detectOutcome({
      exitCode: handoff.status.exitCode,
      result: handoff.result,
      texts: handoff.texts,
      limitStreak: deps.limitStreak,
      now: deps.now(),
    });
    // A usage limit hit in the handoff turn pauses the runner as any limit does; a fresh session would hit it too.
    if (handoffOutcome.kind === 'limit') {
      return outcomeOf(handoff);
    }
    const text = handoff.result?.text ?? '';
    const complete = handoff.result !== null && !handoff.result.isError && isHandoffComplete(text);
    const bytes = await writeHandoffFile(
      plan.handoffFile,
      complete
        ? sessionHandoffOf(text)
        : fallbackHandoffOf({
            ...plan.job,
            sessions: watch.restarts + 1,
            elapsedMinutes: Math.max(
              0,
              Math.floor((deps.now().getTime() - plan.startedAt.getTime()) / 60_000),
            ),
            contextTokens: watch.context.tokens,
            tools: session.tools,
          }),
    );
    notice({
      watch: 'handoff',
      outcome: complete ? 'session' : 'fallback',
      bytes,
      tokens: watch.context.tokens,
    });
    watch.restarts += 1;
    transition('restarting');
    notice({ watch: 'restart', n: watch.restarts, sessions: watch.restarts + 1 });
    prompt = `${plan.prompt}\n${RESTART_LINE}`;
  }

  async function runMainSession(sessionPrompt: string): Promise<MainSession> {
    watch.context = initialContextState(plan.limit);
    const running = await deps.launch({ prompt: sessionPrompt, maxTurns: plan.maxTurns });
    transition('ok');
    // One holder, not `let`s: the stream callback writes these, and TypeScript does not see writes made in a closure.
    const seen = { sessionId: null as string | null, armed: false, killed: false, noticedStep: 0 };
    const tools: string[] = [];

    const observe = (parsed: StreamLine): void => {
      deps.push(...parsed.events);
      seen.sessionId = seen.sessionId ?? parsed.sessionId;
      tools.push(...parsed.tools);
      tools.splice(0, Math.max(0, tools.length - TOOL_TAIL));
      const before = watch.context;
      const after = contextStateOf(before, parsed);
      watch.context = after;
      watch.contextTokensMax = Math.max(watch.contextTokensMax, after.maxTokens);
      if (after.compactions !== before.compactions && parsed.compaction !== null) {
        watch.compactions += 1;
        notice({
          watch: 'compaction',
          trigger: parsed.compaction.trigger,
          preTokens: parsed.compaction.preTokens,
        });
        deps.report(watch.dto());
      }
      const step = Math.floor(after.tokens / CONTEXT_NOTICE_STEP);
      if (step > seen.noticedStep) {
        seen.noticedStep = step;
        notice({ watch: 'context', tokens: after.tokens, limit: after.limit });
      }
      if (after.level !== before.level && !seen.armed) {
        transition(after.level === 'ok' ? 'ok' : 'near-limit');
      }
      if (after.level === 'over-limit' && !seen.armed) {
        seen.armed = armKill(seen.sessionId);
      }
      // The tool has returned and the model's next request is in flight: the one moment no tool is cut off.
      if (seen.armed && !seen.killed && parsed.toolResult) {
        seen.killed = true;
        deps.kill(running).catch(deps.reportError);
      }
    };

    const streamed = await streamProcess(running, deps.push, observe);
    // A session that ended by itself finished its turn: the job is done, whatever its fill.
    const end: SessionEnd =
      seen.killed && seen.sessionId !== null
        ? { kind: 'handoff', sessionId: seen.sessionId }
        : { kind: 'finish' };
    return { ...streamed, end, tools };
  }

  /** Whether a kill may be armed now; says once why not when it may not. */
  function armKill(sessionId: string | null): boolean {
    if (!plan.canRestart) {
      if (!once.has('restart-unavailable')) {
        once.add('restart-unavailable');
        notice({ watch: 'restart-unavailable', reason: 'backend' });
      }
      return false;
    }
    if (sessionId === null) {
      if (!once.has('session-id')) {
        once.add('session-id');
        notice({ watch: 'restart-unavailable', reason: 'session-id' });
      }
      return false;
    }
    if (watch.restarts >= plan.maxRestarts) {
      if (!once.has('restart-cap')) {
        once.add('restart-cap');
        notice({ watch: 'restart-cap', n: watch.restarts });
      }
      return false;
    }
    return true;
  }

  async function runHandoffTurn(sessionId: string): Promise<StreamedProcess> {
    const running = await deps.launch({
      prompt: HANDOFF_PROMPT,
      maxTurns: HANDOFF_MAX_TURNS,
      resume: sessionId,
    });
    const timer = setTimeout(() => {
      deps.kill(running).catch(deps.reportError);
    }, plan.handoffTurnMs ?? HANDOFF_TURN_MS);
    timer.unref();
    try {
      // The handoff is the session's state: its text stays out of the run log, only tool names and notices go in.
      return await streamProcess(running, deps.push, (parsed) => {
        deps.push(...parsed.events.filter((event) => !('line' in event.payload)));
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
