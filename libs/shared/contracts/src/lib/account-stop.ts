import { isUlid } from './account';
import { InputError, checked, record, type InputCheck } from './tracker/inputs';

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

/** The body of `POST /api/v1/accounts/:id/resume`: the stop the owner saw, so a stale page never lifts a newer one. */
export interface AccountResumeInput {
  readonly stopId: string;
}

export function checkAccountResumeInput(body: unknown): InputCheck<AccountResumeInput> {
  return checked(() => {
    const { stopId } = record(body, ['stopId']);
    if (!isUlid(stopId)) {
      throw new InputError('stopId', 'stopId must be the id of the stop to lift');
    }
    return { stopId };
  });
}

/** The answer of `POST /api/v1/accounts/:id/resume` (#1559): the stop it closed. */
export interface AccountResumeDto {
  readonly id: string;
  readonly stoppedAt: string;
  readonly resumedAt: string;
}
