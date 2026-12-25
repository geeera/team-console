/**
 * The answer of `POST /api/v1/accounts/:id/stop` (#1559): 201 for a new stop, 200 for the one already open. It is sent
 * only after the stop is written, so any other answer means nothing was stopped.
 */
export interface AccountStopDto {
  readonly id: string;
  readonly stoppedAt: string;
  /** Jobs this request cancelled; a repeat counts only what became live since. */
  readonly cancelledJobs: number;
}
