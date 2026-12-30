/** The share of the lease after which the job stops: the rest is for ending its processes before another run may start. */
const FENCE_SHARE = 0.9;
/** How soon after the host wakes the job stops, when it slept through the lease. */
const LOOK_EVERY_MS = 5_000;

export interface LeaseFenceDeps {
  readonly leaseMs: number;
  readonly now: () => Date;
  readonly onLapse: () => void;
  /** Where the lease starts when that was before the fence was set. */
  readonly heldFrom?: Date | undefined;
}

/**
 * The runner's own end of the job's lease. Past the lease the console gives the job to another runner or calls it lost,
 * and no later heartbeat brings it back, so a job whose heartbeats are not accepted stops shortly before that. The
 * clock is looked at every few seconds instead of one long timer: timers stand still while the host sleeps, the lease
 * does not.
 */
export class LeaseFence {
  private heldFrom: number;
  private readonly looking: NodeJS.Timeout;

  constructor(private readonly deps: LeaseFenceDeps) {
    this.heldFrom = (deps.heldFrom ?? deps.now()).getTime();
    this.looking = setInterval(() => this.look(), Math.min(LOOK_EVERY_MS, deps.leaseMs / 60));
  }

  /** A heartbeat sent at `sentAt` was accepted: the console's lease runs at least from there. */
  held(sentAt: Date): void {
    this.heldFrom = Math.max(this.heldFrom, sentAt.getTime());
  }

  disarm(): void {
    clearInterval(this.looking);
  }

  private look(): void {
    const now = this.deps.now().getTime();
    // A clock that was set back must not stretch the lease.
    this.heldFrom = Math.min(this.heldFrom, now);
    if (now - this.heldFrom >= this.deps.leaseMs * FENCE_SHARE) {
      this.disarm();
      this.deps.onLapse();
    }
  }
}
