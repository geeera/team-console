/** While something the view shows is live, it is read this often (#464: a runner polls the queue about every minute). */
export const LIVE_POLL_MS = 10_000;
/** With nothing live, a read a minute is enough to notice a change made elsewhere. */
export const IDLE_POLL_MS = 60_000;

export type PollVisibility = 'visible' | 'hidden';

/**
 * The wait before the next run at this visibility, asked after every run and on every visibility change; `null` runs
 * nothing on a timer or a wake-up (hidden, given up), so only `runNow()` reads.
 */
export type PollDelay = (visibility: PollVisibility) => number | null;

export interface VisiblePollOptions {
  /** Also run at once when the browser comes back on line, as when the page is shown again. */
  readonly wakeOnOnline?: boolean;
  /** Run first now instead of one delay away. */
  readonly runAtStart?: boolean;
}

export interface VisiblePoll {
  /** One run now, whatever the timer says; joins a run already under way. The timer starts over after it. */
  runNow(): Promise<void>;
  /** No run on a timer or a wake-up before `at` (`Date.now()`), e.g. a 429's `Retry-After`; `runNow()` still runs. */
  holdUntil(at: number): void;
  /** Asks `delayMs` again now, for a cadence that changed between runs (e.g. a poll that gave up). */
  reschedule(): void;
  /** No more runs; a run still under way finishes but schedules nothing. */
  stop(): void;
}

/**
 * The timers of a poll the console shows (#1261): the first run one `delayMs` away (now with `runAtStart`), then
 * again `delayMs` after each run ends, at the page's visibility at that moment; one run at once when the page is shown
 * again (and, with `wakeOnOnline`, when the network comes back), however many events arrive; nothing before
 * `holdUntil`. It knows nothing of what is read. `tick` must not reject: a failed read is the caller's state to keep,
 * not the poller's.
 */
export function startVisiblePoll(
  document: Document,
  tick: () => Promise<void>,
  delayMs: PollDelay,
  options: VisiblePollOptions = {},
): VisiblePoll {
  const view = options.wakeOnOnline === true ? document.defaultView : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let heldUntil = 0;
  let isStopped = false;
  const visibility = (): PollVisibility => (document.visibilityState === 'visible' ? 'visible' : 'hidden');
  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const schedule = (): void => {
    clear();
    if (isStopped) {
      return;
    }
    const delay = delayMs(visibility());
    if (delay !== null) {
      timer = setTimeout(() => void runNow(), Math.max(delay, heldUntil - Date.now()));
    }
  };
  const runNow = (): Promise<void> => {
    if (isStopped) {
      return Promise.resolve();
    }
    if (inFlight !== null) {
      return inFlight;
    }
    clear();
    // `finally`, not `then`: a tick that breaks its contract still leaves the poll running, and the caller sees why.
    const run = tick().finally(() => {
      inFlight = null;
      schedule();
    });
    inFlight = run;
    return run;
  };
  const wake = (): void => {
    if (visibility() === 'visible' && Date.now() >= heldUntil && delayMs('visible') !== null) {
      void runNow();
    }
  };
  const onVisibility = (): void => {
    if (visibility() === 'visible') {
      wake();
    } else if (inFlight === null) {
      schedule();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  view?.addEventListener('online', wake);
  if (options.runAtStart === true) {
    void runNow();
  } else {
    schedule();
  }
  return {
    runNow,
    holdUntil: (at) => {
      heldUntil = at;
      if (timer !== null) {
        schedule();
      }
    },
    reschedule: () => {
      if (inFlight === null) {
        schedule();
      }
    },
    stop: () => {
      isStopped = true;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
      view?.removeEventListener('online', wake);
    },
  };
}

/**
 * Runs `tick` now, then again `delayMs()` after each run ends, only while `document` is visible: a hidden page drops
 * its timer, and coming back runs `tick` at once. `delayMs` is asked after every run, so the cadence follows what
 * the last read found. The returned function stops it; a `tick` still running finishes but schedules nothing.
 * `tick` must not reject: a failed read is the caller's state to keep, not the poller's.
 */
export function pollWhileVisible(
  document: Document,
  tick: () => Promise<void>,
  delayMs: () => number,
): () => void {
  const poll = startVisiblePoll(
    document,
    tick,
    (visibility) => (visibility === 'visible' ? delayMs() : null),
    {
      runAtStart: true,
    },
  );
  return () => poll.stop();
}
