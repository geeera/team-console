import type { RunnerHelp, RunnerHelpProblem } from '@console/entities/runner';
import type { RunnerDto } from '@shared/contracts';

/**
 * What the help dialog shows (#1552 UX §4): a problem's own view with its steps (outdated, offline), the D3 note
 * (`held`, a runner the projects picker cannot fix), the problem gone (`fixed`), or another problem that has its own
 * dialog (`changed`: a short view whose button opens it).
 */
export type HelpView =
  | { readonly kind: 'outdated' | 'offline' | 'held'; readonly subject: RunnerDto; readonly others: number }
  | { readonly kind: 'fixed'; readonly subject: RunnerDto }
  | { readonly kind: 'changed'; readonly problem: RunnerHelpProblem };

/** A restart drops `online` for a moment: an outdated runner going offline is given this long before the view swaps. */
export const OUTDATED_OFFLINE_GRACE_MS = 60_000;

export interface HelpFollow {
  readonly view: HelpView;
  /** When an outdated view first saw the offline state; `null` otherwise. */
  readonly offlineSince: number | null;
}

/** The dialog's first view for a problem it shows itself. */
export function helpViewOf(help: RunnerHelp, held: boolean): HelpView | null {
  switch (help.kind) {
    case 'outdated':
    case 'offline':
      return { kind: help.kind, subject: help.subject, others: help.others };
    case 'no-projects':
      return held ? { kind: 'held', subject: help.subject, others: help.others } : null;
    default:
      return null;
  }
}

/**
 * How an open dialog follows a new reading (#1552 UX §4.6). Only a problem's own view follows: `fixed` and `changed`
 * wait for the owner. `help` is `null` when nothing could be read (a failed poll), which keeps the view. The problem
 * gone is `fixed` in place, with the subject as last read; the same problem refreshes its subject silently (a revoked
 * subject is replaced by the new nearest one); outdated → offline waits out the grace; any other problem swaps.
 */
export function followHelp(
  current: HelpFollow,
  help: RunnerHelp | null,
  runners: readonly RunnerDto[],
  now: number,
): HelpFollow {
  const view = current.view;
  if (help === null || view.kind === 'fixed' || view.kind === 'changed') {
    return current;
  }
  if (help.kind === 'healthy') {
    const subject = runners.find((runner) => runner.id === view.subject.id) ?? view.subject;
    return { view: { kind: 'fixed', subject }, offlineSince: null };
  }
  if (help.kind === 'no-runner') {
    return { view: { kind: 'changed', problem: help.kind }, offlineSince: null };
  }
  if (help.kind === view.kind || (help.kind === 'no-projects' && view.kind === 'held')) {
    return { view: { ...view, subject: help.subject, others: help.others }, offlineSince: null };
  }
  if (view.kind === 'outdated' && help.kind === 'offline') {
    const since = current.offlineSince ?? now;
    if (now - since < OUTDATED_OFFLINE_GRACE_MS) {
      return { view, offlineSince: since };
    }
  }
  if (help.kind === 'outdated' || help.kind === 'offline') {
    return { view: { kind: help.kind, subject: help.subject, others: help.others }, offlineSince: null };
  }
  return { view: { kind: 'changed', problem: help.kind }, offlineSince: null };
}

/** The state the view stands for, for the session's once-per-state memory; `null` for `fixed`. */
export function problemOfView(view: HelpView): RunnerHelpProblem | null {
  switch (view.kind) {
    case 'outdated':
    case 'offline':
      return view.kind;
    case 'held':
      return 'no-projects';
    case 'changed':
      return view.problem;
    case 'fixed':
      return null;
  }
}

/** Whether the view waits for the runner, so the dialog reads it again while open (every 10 s). */
export function isWaitingView(view: HelpView): boolean {
  return view.kind === 'outdated' || view.kind === 'offline';
}
