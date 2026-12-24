import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  effect,
  ErrorHandler,
  inject,
  Injectable,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import {
  isHeldByOtherOwners,
  RunnerHelpEntry,
  type RunnerHelp,
  type RunnerHelpProblem,
} from '@console/entities/runner';
import { InstallOffer } from '@console/features/install-app';
import { TranslocoService } from '@console/shared/i18n';
import { hasUnsavedField } from '@console/shared/platform';
import { isPageScrollLocked, isPhoneSignal, Sheet } from '@console/shared/ui';
import { firstValueFrom } from 'rxjs';
import { RunnerHelpDialog, type RunnerHelpDialogData, type RunnerHelpOutcome } from './runner-help-dialog';
import { RunnerHelpMemory } from './runner-help-memory';
import { RunnerHelpState } from './runner-help-state';
import { helpViewOf, problemOfView } from './runner-help-view';
import { RunnerSetupFlow } from './runner-setup-flow';

/** A read older than this is repeated when the page is shown again (#1552 UX §2). */
export const RUNNER_HELP_STALE_MS = 60_000;

/** The runner screens and the setup flow, where the help never opens by itself (§2): they are the fix already. */
export function isHelpQuietRoute(url: string): boolean {
  const [path = '', fragment = ''] = url.split('#', 2);
  const route = path.split('?', 1)[0] ?? '';
  return (
    route === '/settings/runners' ||
    route.startsWith('/settings/runners/') ||
    /^\/settings\/projects\/[^/]+$/.test(route) ||
    (route === '/overview' && fragment === 'add-project')
  );
}

/** How a help dialog was opened: by itself (once per state), or from the shell's entry (focus goes back there). */
type HelpOrigin =
  { readonly kind: 'auto' } | { readonly kind: 'entry'; readonly element: HTMLElement | null };

/**
 * The runner help's controller (#1552): reads the account's runners once the first screen is in, keeps the shell's
 * entry in step with the problem, and opens the problem's dialog by itself at most once per state and session — only
 * for an owner, after a successful read, on a quiet page (no dialog, no draft, no install card, not a runner or setup
 * screen). A blocked open is tried again at the next navigation and when the page is shown again.
 */
@Injectable({ providedIn: 'root' })
export class RunnerHelpController {
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly sheet = inject(Sheet);
  private readonly state = inject(RunnerHelpState);
  private readonly projects = inject(ProjectsStore);
  private readonly entry = inject(RunnerHelpEntry);
  private readonly memory = inject(RunnerHelpMemory);
  private readonly installOffer = inject(InstallOffer);
  private readonly flow = inject(RunnerSetupFlow);
  private readonly transloco = inject(TranslocoService);
  private readonly errors = inject(ErrorHandler);
  private readonly isPhone = isPhoneSignal();

  private readonly started = signal(false);
  private isOpen = false;
  private reading: Promise<void> | null = null;

  constructor() {
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(this.entry.attach((origin) => this.openFromEntry(origin)));

    // The entry follows the problem; a read under way keeps the last answer, so it does not blink.
    effect(() => {
      const status = this.state.runners.status();
      const problem = this.state.problem();
      if (status !== 'loading') {
        untracked(() => this.entry.show(problem));
      }
    });
    effect(() => {
      if (this.started() && this.state.problem() !== null) {
        untracked(() => this.tryAutoOpen());
      }
    });

    const navigation = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        if (!this.started()) {
          void this.start();
        } else {
          this.tryAutoOpen();
        }
      }
    });
    const onVisible = (): void => {
      if (this.document.visibilityState === 'visible' && this.started()) {
        void this.readIfStale().then(() => this.tryAutoOpen());
      }
    };
    this.document.addEventListener('visibilitychange', onVisible);
    destroyRef.onDestroy(() => {
      navigation.unsubscribe();
      this.document.removeEventListener('visibilitychange', onVisible);
    });
    if (this.router.navigated) {
      void this.start();
    }
  }

  /** Once the first screen is in: the projects decide whether a runner is needed, then the runners are read. */
  private async start(): Promise<void> {
    if (this.started() || this.reading !== null) {
      return;
    }
    await this.read(async () => {
      await this.projects.ready();
      await this.state.runners.ready();
    });
    this.started.set(true);
  }

  private async readIfStale(): Promise<void> {
    const at = this.state.runners.readAt();
    if (this.isOpen || (at !== null && Date.now() - at < RUNNER_HELP_STALE_MS)) {
      return;
    }
    await this.read(async () => {
      await this.state.runners.refresh();
    });
  }

  private async read(work: () => Promise<void>): Promise<void> {
    if (this.reading !== null) {
      return this.reading;
    }
    this.reading = (async () => {
      try {
        await work();
      } catch (error: unknown) {
        this.errors.handleError(error);
      } finally {
        this.reading = null;
      }
    })();
    return this.reading;
  }

  private tryAutoOpen(): void {
    const problem = this.state.problem();
    const help = this.state.help();
    if (problem === null || help === null || !this.isQuiet() || this.memory.wasShown(problem)) {
      return;
    }
    void this.open(help, { kind: 'auto' });
  }

  private isQuiet(): boolean {
    return (
      !this.isOpen &&
      this.document.visibilityState === 'visible' &&
      !this.sheet.hasOpen() &&
      !isPageScrollLocked(this.document) &&
      !hasUnsavedField(this.document) &&
      !this.installOffer.isShownHere() &&
      !isHelpQuietRoute(this.router.url)
    );
  }

  private openFromEntry(element: HTMLElement | null): void {
    const help = this.state.help();
    if (help === null || help.kind === 'healthy' || this.isOpen) {
      return;
    }
    void this.open(help, { kind: 'entry', element });
  }

  private async open(help: RunnerHelp, origin: HelpOrigin): Promise<void> {
    if (help.kind === 'healthy') {
      return;
    }
    this.isOpen = true;
    let toMain = false;
    try {
      toMain = await this.openFor(help, origin);
    } catch (error: unknown) {
      this.errors.handleError(error);
    } finally {
      this.isOpen = false;
      this.returnFocus(origin, toMain);
    }
  }

  /** Opens the problem's own dialog; answers whether focus should go to the main column when it closes. */
  private async openFor(
    help: Exclude<RunnerHelp, { kind: 'healthy' }>,
    origin: HelpOrigin,
  ): Promise<boolean> {
    const auto = origin.kind === 'auto';
    const mark = (problem: RunnerHelpProblem): void => {
      if (auto) {
        this.memory.markShown(problem);
      }
    };
    const t = (key: string, params?: Record<string, unknown>): string =>
      this.transloco.translate(`runners.help.${key}`, params);
    switch (help.kind) {
      case 'no-runner': {
        const opened = this.flow.connect({ lead: t('noRunner.lead') });
        mark('no-runner');
        await opened;
        return false;
      }
      case 'sign-in': {
        const subject = help.subject;
        const opened = this.flow.check(subject, {
          lead: t('signIn.lead', { name: subject.name }),
          ...(subject.lastCheck ? { stored: subject.lastCheck } : {}),
        });
        mark('sign-in');
        await opened;
        return false;
      }
      case 'no-projects':
        if (!isHeldByOtherOwners(help.subject)) {
          const opened = this.flow.editProjects(help.subject, {
            lead: t('noProjects.lead', { name: help.subject.name }),
          });
          mark('no-projects');
          await opened;
          return false;
        }
        break;
      default:
        break;
    }
    const view = helpViewOf(help, true);
    if (view === null) {
      return false;
    }
    const title: WritableSignal<string> = signal('');
    const ref = this.sheet.open<RunnerHelpOutcome, RunnerHelpDialogData>(RunnerHelpDialog, {
      title,
      width: 'wide',
      size: this.isPhone() ? 'full' : 'default',
      data: { view, title },
    });
    const problem = problemOfView(view);
    if (problem !== null) {
      mark(problem);
    }
    const outcome = await firstValueFrom(ref.closed, { defaultValue: undefined });
    return this.after(outcome, origin);
  }

  private async after(outcome: RunnerHelpOutcome | undefined, origin: HelpOrigin): Promise<boolean> {
    switch (outcome?.kind) {
      case 'done':
        return true;
      case 'runners':
        await this.router.navigateByUrl('/settings/runners');
        return true;
      case 'open': {
        const help = this.state.help();
        if (help !== null && help.kind === outcome.problem) {
          return this.openFor(help, origin.kind === 'auto' ? { kind: 'entry', element: null } : origin);
        }
        return false;
      }
      default:
        return false;
    }
  }

  /**
   * The kit gives focus back to what had it before the dialog. When that is gone (the entry hid with the problem, a
   * screen changed) or the owner finished, the main column takes it, so focus never drops to the page itself (§6).
   */
  private returnFocus(origin: HelpOrigin, toMain: boolean): void {
    setTimeout(() => {
      const active = this.document.activeElement;
      const lost = active === null || active === this.document.body;
      if (toMain || lost) {
        this.document.getElementById('tc-main')?.focus();
        return;
      }
      if (origin.kind === 'entry' && origin.element?.isConnected && active !== origin.element) {
        origin.element.focus();
      }
    });
  }
}
