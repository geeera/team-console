import { createInterface } from 'node:readline';
import {
  JOB_MODEL_USAGE_MAX,
  JOB_MODEL_USAGE_METRIC,
  JOB_WATCH_VERSION,
  type JobEventInput,
  type JobModelUsage,
  type JobStallOutcome,
  type JobWatchDto,
  type JobWatchState,
} from '@shared/contracts';
import type { ExitStatus, RunningJob } from '../backends/backend';
import { detectOutcome } from '../budget/detect';
import { EVENT_TEXT_MAX, parseStreamLine, type StreamLine, type StreamResult } from '../claude/stream-json';
import type { StreamRateLimit } from '../limits/rate-limit-event';
import { contextStateOf, initialContextState, type ContextState } from './context-watch';
import {
  fallbackHandoffOf,
  isHandoffComplete,
  sessionHandoffOf,
  writeHandoffFile,
  type FallbackFacts,
} from './handoff';
import {
  HANDOFF_MAX_TURNS,
  HANDOFF_PROMPT,
  NUDGE_MAX_TURNS,
  RESTART_LINE,
  SILENT_PROMPT,
  STALL_PROMPT,
} from './prompts';
import {
  nextSilenceCheckMsOf,
  nudgeBackoffMsOf,
  stallDecisionOf,
  type StallReason,
  type StallSettings,
} from './stall-watch';
import { CONTEXT_NOTICE_STEP, watchEventOf, type WatchNotice } from './watch-notice';

/**
 * A job's sessions (#1320 S1, architect note §3.1): one `claude -p` process after another in the same sandbox, under
 * the same lease, token and launch controls. A session over its context limit is killed at a tool boundary (no tool is
 * running then), resumed for one turn that writes the state handoff, and replaced by a fresh session whose prompt is the
 * job's own plus `RESTART_LINE`. The stall watcher (S2, §3.2) judges every session too: a turn that ended without the
 * job's final report line is resumed with `STALL_PROMPT` after a backoff, a session silent past `stallMinutes` is
 * killed and resumed with `SILENT_PROMPT`, and once `maxNudges` are spent the job finishes as it is with
 * `metrics.stall = 'escalated'`, which the console shows the owner. The decision after each session is one `SessionEnd`.
 *
 * Kills reuse the job's `backend.kill`, and the watchers only act where a resume can find the transcript (`user`, and
 * `none` in fixtures): on `container` they report and never kill (owner decision D6). A Stop, a lost lease or a
 * shutdown ends the loop at once, a nudge's backoff included.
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
  /** The role's turn limit; the handoff turn and a stall nudge have their own. */
  readonly maxTurns?: number | undefined;
  readonly limit: number;
  readonly maxRestarts: number;
  /** Whether this backend may kill and resume (`user`, `none`); otherwise the watchers only report. */
  readonly canRestart: boolean;
  readonly handoffFile: string;
  /** What the runner's own fallback handoff says about the job; `kind` also picks the final-marker rule (S2). */
  readonly job: Pick<FallbackFacts, 'kind' | 'attempt' | 'items'>;
  readonly startedAt: Date;
  readonly handoffTurnMs?: number;
  /** The stall watcher's thresholds (`config.json` `watch`, bounded there). */
  readonly stall: StallSettings;
}

export interface SessionLoopDeps {
  /** Starts one process with the job's launch controls and makes it the job's running process for `stop`. */
  readonly launch: (session: SessionLaunch) => Promise<RunningJob>;
  readonly kill: (running: RunningJob) => Promise<void>;
  readonly push: (...events: JobEventInput[]) => void;
  /** Sends the watch state now (a heartbeat); never throws. */
  readonly report: (watch: JobWatchDto) => void;
  readonly stopped: () => boolean;
  /** Aborted together with `stopped()` turning true: a nudge's backoff ends on it. */
  readonly stopSignal: AbortSignal;
  readonly reportError: (error: unknown) => void;
  readonly now: () => Date;
  /** Arms a one-shot timer and returns its disarm: `setTimeout` in the runner, a fake clock in specs. */
  readonly armTimer: (fire: () => void, ms: number) => () => void;
  readonly limitStreak: number;
  /** Every `rate_limit_event` of every process of the job, the handoff turn's included (#1326); never throws. */
  readonly observeRateLimit?: (event: StreamRateLimit) => void;
}

export type SessionMetrics = Record<string, number | string | readonly JobModelUsage[]>;

export interface SessionsOutcome {
  readonly status: ExitStatus;
  /** The last process's result: the job's summary, `next` and outcome come from it. */
  readonly result: StreamResult | null;
  readonly texts: readonly string[];
  readonly metrics: SessionMetrics;
  /** Why the job escalated to the owner (S2); `null` when it did not. */
  readonly escalated: StallReason | null;
}

/** The job-wide watch state the heartbeat reports between transitions. */
export class JobWatch {
  state: JobWatchState = 'ok';
  context: ContextState;
  restarts = 0;
  compactions = 0;
  contextTokensMax = 0;
  nudges = 0;
  silentForSeconds: number | null = null;
  escalated: StallReason | null = null;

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
      nudges: this.nudges,
      compactions: this.compactions,
      silentForSeconds: this.silentForSeconds,
      at: this.now().toISOString(),
    };
  }
}

/** Rounded to the micro-dollar: a float sum must not read as 0.07000000000000001. */
const toMicroUsd = (usd: number): number => Math.round(usd * 1e6) / 1e6;

/** An unknown part makes the sum unknown, never smaller. */
const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

/** The sessions' splits added up per model; `null` when any session has none, or there are too many models to report. */
function mergedModelUsageOf(
  sessions: readonly (readonly JobModelUsage[] | null)[],
): readonly JobModelUsage[] | null {
  const byModel = new Map<string, JobModelUsage>();
  for (const session of sessions) {
    if (session === null) {
      return null;
    }
    for (const entry of session) {
      const seen = byModel.get(entry.model);
      byModel.set(
        entry.model,
        seen === undefined
          ? entry
          : {
              model: entry.model,
              usd: plus(seen.usd, entry.usd),
              tokens: {
                input: plus(seen.tokens.input, entry.tokens.input),
                output: plus(seen.tokens.output, entry.tokens.output),
                cacheRead: plus(seen.tokens.cacheRead, entry.tokens.cacheRead),
                cacheWrite: plus(seen.tokens.cacheWrite, entry.tokens.cacheWrite),
              },
            },
      );
    }
  }
  if (byModel.size === 0 || byModel.size > JOB_MODEL_USAGE_MAX) {
    return null;
  }
  return [...byModel.values()].map((entry) => ({
    ...entry,
    usd: entry.usd === null ? null : toMicroUsd(entry.usd),
  }));
}

/**
 * Sums over sessions. A resumed session's `total_cost_usd` already holds its earlier spend, so the cost is each
 * session's last result summed; `modelUsage` counts the same way. The other token counts and turns are per process and
 * sum over every result.
 */
class UsageTotals {
  private readonly lastCost = new Map<string, number>();
  /** `null` for a session whose last result gave no split: the job's split is then unknown. */
  private readonly lastModelUsage = new Map<string, readonly JobModelUsage[] | null>();
  private readonly sums = new Map<string, number>();
  private anonymous = 0;

  add(result: StreamResult | null): void {
    if (result === null) {
      return;
    }
    this.anonymous += 1;
    const session = result.sessionId ?? `anonymous-${String(this.anonymous)}`;
    if (result.costUsd !== null) {
      this.lastCost.set(session, result.costUsd);
    }
    this.lastModelUsage.set(session, result.modelUsage);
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

  metrics(watch: JobWatch): SessionMetrics {
    const metrics: SessionMetrics = {};
    if (this.lastCost.size > 0) {
      const cost = toMicroUsd([...this.lastCost.values()].reduce((sum, value) => sum + value, 0));
      metrics['costUsd'] = cost;
      metrics['total_cost_usd'] = cost;
    }
    const models = mergedModelUsageOf([...this.lastModelUsage.values()]);
    if (models !== null) {
      metrics[JOB_MODEL_USAGE_METRIC] = models;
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
    // The same rule for the stall watcher (S2): `stall` and `nudges` come with a nudge or an escalation.
    if (watch.nudges > 0 || watch.escalated !== null) {
      metrics['nudges'] = watch.nudges;
      const stall: JobStallOutcome = watch.escalated === null ? 'nudged' : 'escalated';
      metrics['stall'] = stall;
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
  onRateLimit: SessionLoopDeps['observeRateLimit'],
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
    if (parsed.rateLimit !== null) {
      onRateLimit?.(parsed.rateLimit);
    }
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

/** How a session ended, as the loop acts on it. */
type SessionEnd =
  | { readonly kind: 'finish' }
  | { readonly kind: 'handoff'; readonly sessionId: string }
  | { readonly kind: 'nudge'; readonly sessionId: string; readonly reason: StallReason }
  | { readonly kind: 'escalate'; readonly reason: StallReason };

/** Why the watcher killed a live session; the first kill wins. */
type KillReason = 'context' | 'silent-nudge' | 'silent-escalate';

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
  const noticeOnce = (key: 'restart-unavailable' | 'session-id', payload: WatchNotice): void => {
    if (!once.has(key)) {
      once.add(key);
      notice(payload);
    }
  };
  const transition = (state: JobWatchState): void => {
    watch.state = state;
    deps.report(watch.dto());
  };
  const outcomeOf = (last: StreamedProcess): SessionsOutcome => ({
    status: last.status,
    result: last.result,
    texts: last.texts,
    metrics: totals.metrics(watch),
    escalated: watch.escalated,
  });

  let launch: SessionLaunch = { prompt: plan.prompt, maxTurns: plan.maxTurns };
  let isNudge = false;
  for (;;) {
    const session = await runMainSession(launch, isNudge);
    totals.add(session.result);
    if (deps.stopped() || session.end.kind === 'finish') {
      return outcomeOf(session);
    }

    if (session.end.kind === 'escalate') {
      watch.escalated = session.end.reason;
      notice({ watch: 'escalated', reason: session.end.reason, nudges: watch.nudges });
      transition('escalated');
      return outcomeOf(session);
    }

    if (session.end.kind === 'nudge') {
      watch.nudges += 1;
      // A silence kill resumes at once (the work was cut off); a turn without its marker waits for what it awaited.
      const backoffMs = session.end.reason === 'no-marker' ? nudgeBackoffMsOf(watch.nudges) : 0;
      notice({
        watch: 'nudge',
        n: watch.nudges,
        reason: session.end.reason,
        backoffSeconds: Math.round(backoffMs / 1000),
      });
      transition('nudged');
      if (backoffMs > 0) {
        await waitUnlessStopped(backoffMs);
      }
      if (deps.stopped()) {
        return outcomeOf(session);
      }
      // A stall nudge reports or checks once; a silence nudge continues the cut-off work under the role's own limit.
      launch =
        session.end.reason === 'silent'
          ? { prompt: SILENT_PROMPT, maxTurns: plan.maxTurns, resume: session.end.sessionId }
          : { prompt: STALL_PROMPT, maxTurns: NUDGE_MAX_TURNS, resume: session.end.sessionId };
      isNudge = true;
      continue;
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
    launch = { prompt: `${plan.prompt}\n${RESTART_LINE}`, maxTurns: plan.maxTurns };
    isNudge = false;
  }

  async function runMainSession(sessionLaunch: SessionLaunch, nudged: boolean): Promise<MainSession> {
    watch.context = initialContextState(plan.limit);
    watch.silentForSeconds = null;
    // The state a session rests in when nothing is wrong: a nudged session stays `nudged` until it ends.
    const resting = (): JobWatchState =>
      watch.context.level !== 'ok' ? 'near-limit' : nudged ? 'nudged' : 'ok';
    const running = await deps.launch(sessionLaunch);
    transition(resting());
    // One holder, not `let`s: the stream callback writes these, and TypeScript does not see writes made in a closure.
    const seen = {
      sessionId: null as string | null,
      armed: false,
      killedFor: null as KillReason | null,
      noticedStep: 0,
      result: null as StreamResult | null,
      lastLineAt: deps.now().getTime(),
      silentNoticed: false,
      exited: false,
      disarmSilence: null as (() => void) | null,
    };
    const tools: string[] = [];
    const killFor = (reason: KillReason): void => {
      if (seen.killedFor === null) {
        seen.killedFor = reason;
        deps.kill(running).catch(deps.reportError);
      }
    };

    const armSilence = (): void => {
      seen.disarmSilence = deps.armTimer(
        checkSilence,
        nextSilenceCheckMsOf({
          lastLineAt: seen.lastLineAt,
          now: deps.now().getTime(),
          silentNoticed: seen.silentNoticed,
          settings: plan.stall,
        }),
      );
    };
    // Re-armed after each check rather than on each line: a busy stream costs one timer per threshold, not per line.
    function checkSilence(): void {
      seen.disarmSilence = null;
      if (seen.exited || seen.killedFor !== null) {
        return;
      }
      const now = deps.now().getTime();
      const decision = stallDecisionOf({
        kind: plan.job.kind,
        exited: false,
        result: seen.result,
        lastLineAt: seen.lastLineAt,
        now,
        nudges: watch.nudges,
        silentNoticed: seen.silentNoticed,
        settings: plan.stall,
      });
      if (decision === 'kill-and-nudge' || decision === 'escalate') {
        if (!plan.canRestart) {
          // `container` (D6): no kill without a way back; `maxMinutes` still bounds the job. A new line re-arms.
          noticeOnce('restart-unavailable', { watch: 'restart-unavailable', reason: 'backend' });
          return;
        }
        // Without a session id there is nothing to resume: the kill ends the job as an escalation.
        killFor(
          decision === 'kill-and-nudge' && seen.sessionId !== null ? 'silent-nudge' : 'silent-escalate',
        );
        return;
      }
      if (decision === 'notice-silent') {
        seen.silentNoticed = true;
        watch.silentForSeconds = Math.max(0, Math.floor((now - seen.lastLineAt) / 1000));
        notice({ watch: 'silent', seconds: watch.silentForSeconds });
        transition('silent');
      } else if (seen.result !== null) {
        // The turn printed its result and waits on background work: not silence, and nothing more to judge.
        return;
      }
      armSilence();
    }

    const observe = (parsed: StreamLine): void => {
      deps.push(...parsed.events);
      seen.lastLineAt = deps.now().getTime();
      seen.result = parsed.result ?? seen.result;
      if (seen.silentNoticed) {
        seen.silentNoticed = false;
        watch.silentForSeconds = null;
        transition(resting());
      }
      if (seen.disarmSilence === null && seen.killedFor === null) {
        armSilence();
      }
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
      const armedBefore = seen.armed;
      if (after.level !== before.level && !seen.armed) {
        transition(resting());
      }
      if (after.level === 'over-limit' && !seen.armed) {
        seen.armed = armKill(seen.sessionId);
      }
      // The boundary where no tool runs: a main-loop tool result (the model's next request is in flight), or, since
      // headless `-p` may emit no tool-result lines, a later main-loop assistant line that asks for no tool (the model
      // has every earlier tool's result and is writing; none of its own tools has started).
      const boundary =
        parsed.toolResult || (armedBefore && parsed.mainLoopAssistant && parsed.tools.length === 0);
      if (seen.armed && boundary) {
        killFor('context');
      }
    };

    armSilence();
    let streamed: StreamedProcess;
    try {
      streamed = await streamProcess(running, deps.push, observe, deps.observeRateLimit);
    } finally {
      seen.exited = true;
      seen.disarmSilence?.();
      seen.disarmSilence = null;
    }
    const sessionId = seen.sessionId ?? streamed.result?.sessionId ?? null;
    return { ...streamed, end: endOf(seen.killedFor, streamed.result, sessionId), tools };
  }

  /** The loop's next move after a session: a kill of the watcher's own, else how the turn ended. */
  function endOf(
    killedFor: KillReason | null,
    result: StreamResult | null,
    sessionId: string | null,
  ): SessionEnd {
    switch (killedFor) {
      case 'context':
        return sessionId === null ? { kind: 'finish' } : { kind: 'handoff', sessionId };
      case 'silent-nudge':
        return sessionId === null
          ? { kind: 'escalate', reason: 'silent' }
          : { kind: 'nudge', sessionId, reason: 'silent' };
      case 'silent-escalate':
        return { kind: 'escalate', reason: 'silent' };
      case null:
        break;
    }
    if (deps.stopped()) {
      return { kind: 'finish' };
    }
    // A session that ended by itself finished its turn: the job is done unless the turn lacks its final report line.
    const now = deps.now().getTime();
    const decision = stallDecisionOf({
      kind: plan.job.kind,
      exited: true,
      result,
      lastLineAt: now,
      now,
      nudges: watch.nudges,
      silentNoticed: false,
      settings: plan.stall,
    });
    if (decision === 'escalate') {
      return { kind: 'escalate', reason: 'no-marker' };
    }
    if (decision !== 'nudge') {
      return { kind: 'finish' };
    }
    // A nudge resumes the session; where that cannot be done the owner is asked at once.
    if (!plan.canRestart) {
      noticeOnce('restart-unavailable', { watch: 'restart-unavailable', reason: 'backend' });
      return { kind: 'escalate', reason: 'no-marker' };
    }
    if (sessionId === null) {
      noticeOnce('session-id', { watch: 'restart-unavailable', reason: 'session-id' });
      return { kind: 'escalate', reason: 'no-marker' };
    }
    return { kind: 'nudge', sessionId, reason: 'no-marker' };
  }

  /** Whether a kill may be armed now; says once why not when it may not. */
  function armKill(sessionId: string | null): boolean {
    if (!plan.canRestart) {
      noticeOnce('restart-unavailable', { watch: 'restart-unavailable', reason: 'backend' });
      return false;
    }
    if (sessionId === null) {
      noticeOnce('session-id', { watch: 'restart-unavailable', reason: 'session-id' });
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

  function waitUnlessStopped(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (deps.stopSignal.aborted) {
        resolve();
        return;
      }
      let disarm: (() => void) | null = null;
      const done = (): void => {
        disarm?.();
        deps.stopSignal.removeEventListener('abort', done);
        resolve();
      };
      deps.stopSignal.addEventListener('abort', done, { once: true });
      disarm = deps.armTimer(done, ms);
    });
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
      return await streamProcess(
        running,
        deps.push,
        (parsed) => {
          deps.push(...parsed.events.filter((event) => !('line' in event.payload)));
        },
        deps.observeRateLimit,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
