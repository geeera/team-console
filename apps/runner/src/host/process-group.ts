/**
 * `ESRCH`: nothing at that pid (or process group) any more — nothing here is ours to touch, so it is "not
 * found" to every caller. `EPERM`: something is, but the signal was refused; two different causes share
 * this code and the `none` backend’s `kill()` tells them apart instead of folding both into "gone":
 *  - the pid recycled for an unrelated process of another user between our grace period and the next signal
 *    (#702) — that process is not ours either, so this is "not found" too;
 *  - every remaining member of *our own* job's group changed uid (e.g. a sudo/setuid child, #720) — the job
 *    is still there and still running, just unsignalable, and must not be reported as finished.
 * This does *not* cover the pid being recycled for a process of our own uid: that send would succeed with no
 * error at all, and no error code can tell it apart from the real target — the liveness check right before
 * SIGKILL narrows that window instead of trying to detect it.
 */
export function isGone(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
}

export function isRefused(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EPERM';
}

type SignalOutcome = 'signalled' | 'gone' | 'refused';

/** Signals every process of the group `pid` leads. */
export function signalGroup(pid: number, signal: NodeJS.Signals): SignalOutcome {
  try {
    process.kill(-pid, signal);
    return 'signalled';
  } catch (error: unknown) {
    if (isGone(error)) {
      return 'gone';
    }
    if (isRefused(error)) {
      return 'refused';
    }
    throw error;
  }
}

/** Whether the process group `pid` names still has a member, checked with signal 0: no delivery, no side effect. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error: unknown) {
    if (isGone(error) || isRefused(error)) {
      return false;
    }
    throw error;
  }
}
