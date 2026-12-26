/** The share of the lease after which the job stops: the rest is for ending its processes before another run may start. */
const FENCE_SHARE = 0.9;

export interface LeaseFenceDeps {
  readonly leaseMs: number;
  readonly now: () => Date;
  readonly onLapse: () => void;
}

/**
 * The runner's own end of the job's lease. Past the lease the console gives the job to another runner or calls it lost,
 * and no later heartbeat brings it back, so a job whose heartbeats are not accepted stops shortly before that.
 */
export class LeaseFence {
  private heldFrom: number;
  private timer: NodeJS.Timeout | undefined;
  private isDisarmed = false;

  constructor(private readonly deps: LeaseFenceDeps) {
    this.heldFrom = deps.now().getTime();
    this.arm();
  }

  /** A heartbeat sent at `sentAt` was accepted: the console's lease runs at least from there. */
  held(sentAt: Date): void {
    this.heldFrom = Math.max(this.heldFrom, sentAt.getTime());
    this.arm();
  }

  /** After a heartbeat that failed: the timer stands still while the host sleeps, the clock does not. */
  check(): void {
    if (!this.isDisarmed && this.deps.now().getTime() - this.heldFrom >= this.fenceMs) {
      this.deps.onLapse();
    }
  }

  /** For good: the job's last heartbeat goes out after its processes ended, with nothing left to stop. */
  disarm(): void {
    this.isDisarmed = true;
    clearTimeout(this.timer);
  }

  private get fenceMs(): number {
    return this.deps.leaseMs * FENCE_SHARE;
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (this.isDisarmed) {
      return;
    }
    const left = this.heldFrom + this.fenceMs - this.deps.now().getTime();
    // Never longer than the fence itself: a clock set back must not stretch it.
    this.timer = setTimeout(this.deps.onLapse, Math.min(Math.max(0, left), this.fenceMs));
  }
}
