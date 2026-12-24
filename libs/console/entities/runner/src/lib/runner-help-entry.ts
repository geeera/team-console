import { Injectable, signal } from '@angular/core';
import type { RunnerHelpProblem } from './runner-help.model';

/** A problem's i18n segment: `runners.help.entry.<key>` is its label, shared by the shell's entry and the dialog. */
export const RUNNER_HELP_KEYS: Readonly<Record<RunnerHelpProblem, string>> = {
  'no-runner': 'noRunner',
  outdated: 'outdated',
  offline: 'offline',
  'sign-in': 'signIn',
  'no-projects': 'noProjects',
};

/**
 * The shell's quiet entry to the runner help (#1552 UX §5): which problem holds the account's work back, and a way to
 * open its dialog. The help itself (`@console/widgets/runner-help`) is a lazy chunk the app starts; it fills this in
 * and attaches its opener, so the shell, which is eager, carries only these few lines. `null` hides the entry: no
 * problem, a member, a failed read, or the help not loaded yet.
 */
@Injectable({ providedIn: 'root' })
export class RunnerHelpEntry {
  private readonly current = signal<RunnerHelpProblem | null>(null);
  private opener: ((origin: HTMLElement | null) => void) | null = null;

  readonly problem = this.current.asReadonly();

  show(problem: RunnerHelpProblem | null): void {
    this.current.set(problem);
  }

  /** The help's opener; the returned function detaches it again. */
  attach(opener: (origin: HTMLElement | null) => void): () => void {
    this.opener = opener;
    return () => {
      if (this.opener === opener) {
        this.opener = null;
        this.current.set(null);
      }
    };
  }

  /** The entry was pressed: the current problem's dialog opens, and focus comes back to `origin` when it closes. */
  open(origin: HTMLElement | null): void {
    this.opener?.(origin);
  }
}
