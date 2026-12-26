/** How long a step may hold up the job's end unless it says otherwise: the finish and the sandbox's wipe wait for it. */
export const END_STEP_MS = 30_000;

interface EndStep {
  readonly name: string;
  readonly run: () => Promise<void>;
  readonly timeoutMs: number | null;
}

/**
 * What must happen once a job's processes are gone, however it ended: finished, failed, refused at launch or stopped.
 * The steps run once, side by side, before the finish is sent. The console may be out of reach by then, so a step
 * counts on nothing it answers; one that fails or runs out of time is reported and holds up neither the others nor
 * the end.
 */
export class JobEnd {
  private readonly steps: EndStep[] = [];
  private ran: Promise<void> | null = null;

  constructor(private readonly onError: (error: unknown) => void) {}

  /** `timeoutMs` null: the end waits for this step, for one that must not run on beside the next job. */
  add(name: string, run: () => Promise<void>, timeoutMs: number | null = END_STEP_MS): void {
    if (this.ran !== null) {
      throw new Error(`the job has ended: ${name} would never run`);
    }
    this.steps.push({ name, run, timeoutMs });
  }

  run(): Promise<void> {
    this.ran ??= Promise.all(this.steps.map((step) => this.bounded(step))).then(() => undefined);
    return this.ran;
  }

  private async bounded({ name, run, timeoutMs }: EndStep): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      if (timeoutMs !== null) {
        timer = setTimeout(
          () => reject(new Error(`${name} did not end within ${String(timeoutMs)} ms`)),
          timeoutMs,
        );
      }
    });
    try {
      await Promise.race([run(), expired]);
    } catch (error: unknown) {
      this.onError(error);
    } finally {
      clearTimeout(timer);
    }
  }
}
