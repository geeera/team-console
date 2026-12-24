import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { isRunnerHelpProblem, type RunnerHelpProblem } from '@console/entities/runner';

/** The tab's memory of the runner help (#1552 UX §2): a reload keeps it, a new launch of the app starts afresh. */
export const RUNNER_HELP_KEY = 'tc.runner-help.v1';

interface RunnerHelpMemoryV1 {
  readonly shown: readonly RunnerHelpProblem[];
}

/** What a stored value may hold: a list of known problems, nothing else (anything else reads as nothing shown). */
export function shownProblemsOf(raw: string | null): readonly RunnerHelpProblem[] {
  if (raw === null) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || !('shown' in value) || !Array.isArray(value.shown)) {
      return [];
    }
    return [...new Set((value.shown as unknown[]).filter(isRunnerHelpProblem))];
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return [];
    }
    throw error;
  }
}

/**
 * Which problems opened the help by themselves in this session: each at most once (#1552 UX §2). A state is
 * recorded once its dialog is on screen, never by the shell's entry. Storage that is missing or refused (a private
 * window) keeps the memory for this page only, so the help still opens once, not on every navigation.
 */
@Injectable({ providedIn: 'root' })
export class RunnerHelpMemory {
  private readonly storage: Storage | null = sessionStorageOf(inject(DOCUMENT).defaultView);
  private fallback: readonly RunnerHelpProblem[] = [];

  wasShown(problem: RunnerHelpProblem): boolean {
    return this.shown().includes(problem);
  }

  markShown(problem: RunnerHelpProblem): void {
    const shown = this.shown();
    if (shown.includes(problem)) {
      return;
    }
    const next: RunnerHelpMemoryV1 = { shown: [...shown, problem] };
    this.fallback = next.shown;
    try {
      this.storage?.setItem(RUNNER_HELP_KEY, JSON.stringify(next));
    } catch (error: unknown) {
      // A full or refused storage keeps the page's own memory; nothing else to do.
      if (!(error instanceof DOMException)) {
        throw error;
      }
    }
  }

  private shown(): readonly RunnerHelpProblem[] {
    if (this.storage === null) {
      return this.fallback;
    }
    try {
      return [...new Set([...shownProblemsOf(this.storage.getItem(RUNNER_HELP_KEY)), ...this.fallback])];
    } catch (error: unknown) {
      if (error instanceof DOMException) {
        return this.fallback;
      }
      throw error;
    }
  }
}

function sessionStorageOf(view: Window | null): Storage | null {
  try {
    return view?.sessionStorage ?? null;
  } catch (error: unknown) {
    // Reading `sessionStorage` itself throws where storage is blocked.
    if (error instanceof DOMException) {
      return null;
    }
    throw error;
  }
}
