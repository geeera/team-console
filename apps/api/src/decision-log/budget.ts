/**
 * The subrequests one Cron invocation may still spend on the decision log (#1327 S4): the free plan allows 50 per
 * invocation (ADR 0001) and the other sweeps share it, so the log takes a fixed part and every GitHub call pays first.
 */
export class SubrequestBudget {
  constructor(private left: number) {}

  get remaining(): number {
    return this.left;
  }

  /** Takes `count` subrequests if they are all left; `false` (and nothing taken) otherwise. */
  spend(count = 1): boolean {
    if (count > this.left) {
      return false;
    }
    this.left -= count;
    return true;
  }
}
