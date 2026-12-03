import type { ScheduleDto, ScheduleOutcome } from '@shared/contracts';

/** The one line the run view shows about the schedule (#1037 AC 6): the last skip, else the next start. */
export type ScheduleLineView =
  | { readonly kind: 'next'; readonly at: string }
  | { readonly kind: 'skipped'; readonly at: string; readonly outcome: Exclude<ScheduleOutcome, 'started'> };

/**
 * The last fire wins while it was a skip and no slot has come since, so the owner learns why the schedule did not
 * start; otherwise the next start. An off schedule says nothing.
 */
export function scheduleLineOf(schedule: ScheduleDto): ScheduleLineView | null {
  if (!schedule.enabled) {
    return null;
  }
  const last = schedule.last;
  if (last !== null && last.outcome !== 'started') {
    return { kind: 'skipped', at: last.slotAt, outcome: last.outcome };
  }
  return schedule.nextFireAt === null ? null : { kind: 'next', at: schedule.nextFireAt };
}

/** Whether saving `enabled` needs the owner's consent first (Q4): mirrors the Worker's rule, which stays the judge. */
export function needsConsent(schedule: ScheduleDto, enabled: boolean): boolean {
  return (
    enabled &&
    schedule.accessSource === 'subscription' &&
    !(schedule.enabled && schedule.acceptedRiskAt !== null)
  );
}
