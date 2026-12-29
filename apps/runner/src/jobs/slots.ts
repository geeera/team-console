import type { IsolationBackend } from '../backends/backend';
import type { JobReport } from './run-job';

/**
 * The runner's job slots (ADR 0014 sections 1 and 2): one backend each, so a kill, a reap or a git run in one slot never
 * reaches another. A slot whose host is not ready is taken out of service and the others go on; the next start tries it
 * again. The loop is the only one that starts work here and reads the reports.
 */

interface LiveJob {
  readonly supersede: AbortController;
  readonly ended: Promise<void>;
}

export interface Slot {
  readonly number: number;
  readonly backend: IsolationBackend;
}

interface SlotState extends Slot {
  /** The job it runs or ran last: that job's folder is this slot's to clean. */
  jobId: string | null;
  live: LiveJob | null;
  failure: Error | null;
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error('unknown error'));

export class Slots {
  private readonly slots: readonly SlotState[];
  private reports: JobReport[] = [];
  private changed = new AbortController();
  private isRecovered = false;

  constructor(
    backends: readonly IsolationBackend[],
    private readonly log: (line: string) => void,
  ) {
    if (backends.length === 0) {
      throw new RangeError('a runner needs at least one slot');
    }
    // They would share one job user, whose reap and sweep reach every slot's job; S1b gives each slot its own.
    if (backends.filter((backend) => backend.kind === 'user').length > 1) {
      throw new RangeError('the user backend runs one slot');
    }
    this.slots = backends.map((backend, index) => ({
      number: index + 1,
      backend,
      jobId: null,
      live: null,
      failure: null,
    }));
  }

  get liveCount(): number {
    return this.slots.filter((slot) => slot.live !== null).length;
  }

  get hasReports(): boolean {
    return this.reports.length > 0;
  }

  /** Aborted when the next job ends, whatever its result. */
  get nextEnd(): AbortSignal {
    return this.changed.signal;
  }

  /** A slot in service without a job; `null` while all are busy. Throws when none is in service and nothing runs. */
  free(): Slot | null {
    const free = this.slots.find((slot) => slot.live === null && slot.failure === null);
    const failure = this.slots.find((slot) => slot.failure !== null)?.failure;
    if (free === undefined && this.liveCount === 0 && failure) {
      throw failure;
    }
    return free ?? null;
  }

  /**
   * Whether the slot's host is ready for a job. The first call clears every slot before the first claim, since jobs of
   * an earlier process may have been left in any of them.
   */
  async isReady(slot: Slot): Promise<boolean> {
    const due = this.isRecovered ? this.slots.filter((state) => state.number === slot.number) : this.slots;
    this.isRecovered = true;
    for (const state of due) {
      try {
        await state.backend.preflight(this.foldersOfOthers(state));
      } catch (error: unknown) {
        this.quarantine(state, error);
      }
    }
    return this.stateOf(slot).failure === null;
  }

  start(slot: Slot, jobId: string, run: (superseded: AbortSignal) => Promise<JobReport>): void {
    const state = this.stateOf(slot);
    if (state.live !== null) {
      throw new Error(`slot ${String(slot.number)} already runs a job`);
    }
    const supersede = new AbortController();
    const work = async (): Promise<void> => {
      try {
        const report = await run(supersede.signal);
        // Read only now: `takeReports` replaces the list while the job runs.
        this.reports.push(report);
      } catch (error: unknown) {
        this.quarantine(state, error);
      }
      state.live = null;
      const { changed } = this;
      this.changed = new AbortController();
      changed.abort();
    };
    state.jobId = jobId;
    // The callback is synchronous up to its first await, so `live` is set before the job can end.
    state.live = { supersede, ended: Promise.resolve().then(work) };
  }

  /** Ends an attempt at the job that still runs here, completely, before a newer attempt at it may start. */
  async supersede(jobId: string): Promise<void> {
    const live = this.slots.find((slot) => slot.jobId === jobId && slot.live !== null)?.live;
    if (live) {
      this.log(`job ${jobId} was handed out again: ending the attempt that still runs here`);
      live.supersede.abort();
      await live.ended;
    }
  }

  async oneEnds(): Promise<void> {
    await Promise.race(this.liveJobs());
  }

  async allEnd(): Promise<void> {
    await Promise.all(this.liveJobs());
  }

  /** The reports since the last call, in the order the jobs ended. */
  takeReports(): JobReport[] {
    const { reports } = this;
    this.reports = [];
    return reports;
  }

  private liveJobs(): Promise<void>[] {
    return this.slots.flatMap((slot) => (slot.live === null ? [] : [slot.live.ended]));
  }

  private stateOf(slot: Slot): SlotState {
    const state = this.slots.find((candidate) => candidate.number === slot.number);
    if (state === undefined) {
      throw new Error(`there is no slot ${String(slot.number)}`);
    }
    return state;
  }

  private foldersOfOthers(own: SlotState): ReadonlySet<string> {
    return new Set(
      this.slots.flatMap((slot) =>
        slot !== own && slot.jobId !== null && (slot.live !== null || slot.failure !== null)
          ? [slot.jobId]
          : [],
      ),
    );
  }

  private quarantine(state: SlotState, error: unknown): void {
    state.failure = asError(error);
    if (this.slots.length > 1) {
      this.log(
        `slot ${String(state.number)} takes no more jobs until the runner starts again: ${state.failure.message}`,
      );
    }
  }
}
