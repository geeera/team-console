import { LiveAnnouncer } from '@angular/cdk/a11y';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  ErrorHandler,
  inject,
  Injector,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import {
  LINUX_OFFLINE_STEPS,
  macArchOf,
  macOfflineStepsOf,
  macUpdateStepsOf,
  PollTimer,
  POLL_FAILURES_SHOWN,
  RUNNER_HELP_KEYS,
  RUNBOOK_LINUX_URL,
  RUNBOOK_UPDATE_URL,
  runnerPlatformOf,
  type HelpStep,
  type MacArch,
  type RunnerHelpProblem,
} from '@console/entities/runner';
import {
  localDayOf,
  localTimeOf,
  TranslocoPipe,
  TranslocoPluralPipe,
  TranslocoService,
} from '@console/shared/i18n';
import {
  Banner,
  Button,
  Callout,
  CopyCode,
  DIALOG_DATA,
  DialogRef,
  Icon,
  isPhoneSignal,
  Segment,
  SegmentedRadio,
  SheetFooter,
  Spinner,
} from '@console/shared/ui';
import { RUNNER_SMOKE_CHECK_SINCE, type RunnerDto } from '@shared/contracts';
import { agoOf } from './runner-help-ago';
import { RunnerHelpMemory } from './runner-help-memory';
import { RunnerHelpState } from './runner-help-state';
import { followHelp, isWaitingView, problemOfView, type HelpFollow, type HelpView } from './runner-help-view';

export interface RunnerHelpDialogData {
  readonly view: HelpView;
  /** The sheet's heading, which follows the view as it changes in place. */
  readonly title: WritableSignal<string>;
}

/** How the dialog closed: «Позже» (also Escape and the scrim), «Готово», another problem's dialog, or Runners. */
export type RunnerHelpOutcome =
  | { readonly kind: 'later' }
  | { readonly kind: 'done' }
  | { readonly kind: 'open'; readonly problem: RunnerHelpProblem }
  | { readonly kind: 'runners' };

/** While the dialog waits for the runner it reads every 10 s, and stops reading by itself after 10 minutes. */
export const HELP_POLL_MS = 10_000;
export const HELP_POLL_HIDDEN_MS = 60_000;
export const HELP_POLL_LIMIT_MS = 10 * 60_000;

/**
 * The runner help (#1552 UX §4): why no runner takes the account's work and the exact commands that fix it, run on
 * the runner's own machine. Built from the views of `runner-help-view.ts`; while it waits for the runner it reads the
 * account's runners every 10 s (the same store every screen shows), turns into «готов» when the problem is gone, swaps
 * in place to another problem (focusing the new heading and saying so once), and stops reading by itself after ten
 * minutes. It never closes by itself. Commands come from `runner-help-commands.ts`; a runner's name, version and
 * processor are only ever interpolated as text.
 */
@Component({
  selector: 'tc-runner-help-dialog',
  imports: [
    Banner,
    Button,
    Callout,
    CopyCode,
    Icon,
    NgTemplateOutlet,
    Segment,
    SegmentedRadio,
    SheetFooter,
    Spinner,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  templateUrl: './runner-help-dialog.html',
  styleUrl: './runner-help-dialog.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-runner-help',
    '[class.tc-runner-help--phone]': 'isPhone()',
    '[attr.data-view]': 'view().kind',
  },
})
export class RunnerHelpDialog {
  private readonly data = inject<RunnerHelpDialogData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<RunnerHelpOutcome>>(DialogRef);
  private readonly state = inject(RunnerHelpState);
  private readonly memory = inject(RunnerHelpMemory);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly errors = inject(ErrorHandler);

  protected readonly isPhone = isPhoneSignal();
  private readonly follow = signal<HelpFollow>({ view: this.data.view, offlineSince: null });
  protected readonly view = computed(() => this.follow().view);
  private readonly lang = signal(this.transloco.getActiveLang());
  /** Bumped by the grace timer and the clock, so a reading is judged again without a new one. */
  private readonly tick = signal(0);

  private readonly poll = new PollTimer(
    inject(DOCUMENT),
    async (isCurrent) => {
      const read = await this.state.runners.refresh();
      if (!isCurrent()) {
        return;
      }
      if (read) {
        this.poll.answered();
      } else {
        this.poll.missed();
      }
    },
    (error) => this.errors.handleError(error),
  );
  protected readonly silent = this.poll.gaveUp;
  protected readonly pollFailing = computed(() => this.poll.failedPolls() >= POLL_FAILURES_SHOWN);
  protected readonly rechecking = signal(false);
  protected readonly stillSilent = signal(false);

  protected readonly release = this.state.runners.release;
  /** The processor the owner picked when the runner's report is not one a release exists for. */
  protected readonly pickedArch = signal<MacArch>('arm64');
  protected readonly archOptions: readonly { readonly value: MacArch; readonly label: string }[] = [
    { value: 'arm64', label: 'runners.wizard.command.archArm' },
    { value: 'x64', label: 'runners.wizard.command.archIntel' },
  ];
  protected readonly runbookUpdateUrl = RUNBOOK_UPDATE_URL;
  protected readonly runbookLinuxUrl = RUNBOOK_LINUX_URL;
  protected readonly groupId = `runner-help-${String(nextDialogId++)}`;

  protected readonly subject = computed((): RunnerDto | null => {
    const view = this.view();
    return view.kind === 'changed' ? null : view.subject;
  });
  protected readonly others = computed(() => {
    const view = this.view();
    return view.kind === 'outdated' || view.kind === 'offline' || view.kind === 'held' ? view.others : 0;
  });
  protected readonly platform = computed(() => {
    const subject = this.subject();
    return subject === null ? 'mac' : runnerPlatformOf(subject);
  });
  /** The runner's own report, when a release exists for it; otherwise the owner picks (`pickedArch`). */
  protected readonly reportedArch = computed(() => {
    const subject = this.subject();
    return subject === null ? null : macArchOf(subject.host.arch);
  });
  protected readonly arch = computed(() => this.reportedArch() ?? this.pickedArch());

  protected readonly steps = computed((): readonly HelpStep[] | null => {
    const view = this.view();
    if (view.kind === 'outdated') {
      return this.platform() === 'mac'
        ? macUpdateStepsOf(this.release().version, this.arch(), view.subject.version)
        : null;
    }
    if (view.kind === 'offline') {
      return this.platform() === 'mac' ? macOfflineStepsOf(view.subject.version) : LINUX_OFFLINE_STEPS;
    }
    return null;
  });

  /** «5 минут назад (23 декабря, 14:02)», or the enrolment's day and time for a runner never seen. */
  protected readonly since = computed(() => {
    this.tick();
    const subject = this.subject();
    if (subject === null) {
      return null;
    }
    const lang = this.lang();
    const at = subject.lastSeenAt ?? subject.enrolledAt;
    return {
      never: subject.lastSeenAt === null,
      ago: agoOf(at, Date.now(), lang),
      day: localDayOf(at, lang),
      time: localTimeOf(at, lang),
    };
  });

  private readonly title = computed(() => {
    this.lang();
    const view = this.view();
    const t = (key: string, params?: Record<string, unknown>): string =>
      this.transloco.translate(`runners.help.${key}`, params);
    switch (view.kind) {
      case 'outdated':
        return t('outdated.title', { name: view.subject.name });
      case 'offline':
        return t(view.subject.lastSeenAt === null ? 'offline.titleNever' : 'offline.title', {
          name: view.subject.name,
        });
      case 'held':
        return t('entry.noProjects');
      case 'fixed':
        return t('fixed.title', { name: view.subject.name });
      case 'changed':
        return t('changed.title', { label: t(`entry.${RUNNER_HELP_KEYS[view.problem]}`) });
    }
  });

  constructor() {
    const subscription = this.transloco.langChanges$.subscribe((lang) => this.lang.set(lang));
    const clock = setInterval(() => this.tick.update((n) => n + 1), 30_000);
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    inject(DestroyRef).onDestroy(() => {
      subscription.unsubscribe();
      clearInterval(clock);
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
      }
      this.poll.dispose();
    });

    effect(() => this.data.title.set(this.title()));

    // Every reading of the store (this dialog's poll, or any screen's) is judged against the open view.
    effect(() => {
      this.tick();
      const help = this.state.help();
      const runners = this.state.runners.runners();
      untracked(() => {
        const before = this.follow();
        const next = followHelp(before, help, runners, Date.now());
        if (next === before) {
          return;
        }
        this.follow.set(next);
        if (next.offlineSince !== null && before.offlineSince === null) {
          graceTimer = setTimeout(() => {
            graceTimer = null;
            this.tick.update((n) => n + 1);
          }, 60_000);
        }
        if (next.view.kind !== before.view.kind) {
          this.changed(next.view);
        }
      });
    });

    effect(() => {
      if (this.silent()) {
        untracked(() => this.say('runners.help.live.silent'));
      }
    });

    this.startPollFor(this.data.view);
  }

  /** «Позже» (Escape and the scrim close the same way, with no result). */
  protected later(): void {
    this.ref.close({ kind: 'later' });
  }

  protected done(): void {
    this.ref.close({ kind: 'done' });
  }

  protected openRunners(): void {
    this.ref.close({ kind: 'runners' });
  }

  protected openChanged(problem: RunnerHelpProblem): void {
    this.ref.close({ kind: 'open', problem });
  }

  /** «Проверить снова» once the dialog stopped reading by itself; still the same → the «всё ещё» line. */
  protected async recheck(): Promise<void> {
    if (this.rechecking()) {
      return;
    }
    this.rechecking.set(true);
    this.stillSilent.set(false);
    const before = this.view().kind;
    try {
      await this.poll.checkNow();
    } finally {
      this.rechecking.set(false);
    }
    this.stillSilent.set(this.view().kind === before && isWaitingView(this.view()));
  }

  /**
   * A step with several copy blocks names each by its own note, so every copy button and code region has a name of
   * its own (WCAG 2.4.6); the note's closing colon is dropped from the name.
   */
  protected copyAriaOf(stepTitle: string, note: string | null): string {
    return note === null
      ? this.transloco.translate('runners.help.copyAria', { step: stepTitle })
      : this.transloco.translate('runners.help.copyAriaNote', { step: stepTitle, note: nameOfNote(note) });
  }

  protected regionOf(stepTitle: string, note: string | null): string {
    return note === null
      ? this.transloco.translate('runners.help.region', { step: stepTitle })
      : this.transloco.translate('runners.help.regionNote', { step: stepTitle, note: nameOfNote(note) });
  }

  /**
   * The list's version may be inferred from the smoke check (`effectiveRunnerVersionOf`): exactly that release could be
   * any later one, so it is worded «или новее» rather than stated as fact.
   */
  protected isInferredVersion(version: string): boolean {
    return version === RUNNER_SMOKE_CHECK_SINCE;
  }

  protected stepKey(view: HelpView, step: HelpStep): string {
    return `runners.help.${view.kind === 'offline' ? 'offline' : 'outdated'}.steps.${step.id}`;
  }

  private changed(view: HelpView): void {
    const problem = problemOfView(view);
    if (problem !== null) {
      this.memory.markShown(problem);
    }
    this.stillSilent.set(false);
    this.startPollFor(view);
    if (view.kind === 'fixed') {
      this.say('runners.help.live.fixed', { name: view.subject.name });
    } else if (problem !== null) {
      const label = this.transloco.translate(`runners.help.entry.${RUNNER_HELP_KEYS[problem]}`);
      this.say('runners.help.live.changed', { label });
    }
    // The new heading takes focus once it is on screen, so the new view is read from its title (§4.6).
    afterNextRender(
      () => {
        const sheet = this.host.nativeElement.closest('.tc-sheet');
        sheet?.querySelector<HTMLElement>('.tc-sheet__title')?.focus();
      },
      { injector: this.injector },
    );
  }

  private startPollFor(view: HelpView): void {
    if (isWaitingView(view)) {
      this.poll.start({
        visibleMs: HELP_POLL_MS,
        hiddenMs: HELP_POLL_HIDDEN_MS,
        limitMs: HELP_POLL_LIMIT_MS,
      });
    } else {
      this.poll.stop();
    }
  }

  private say(key: string, params?: Record<string, unknown>): void {
    void this.announcer.announce(this.transloco.translate(key, params), 'polite');
  }
}

let nextDialogId = 0;

function nameOfNote(note: string): string {
  return note.trim().replace(/[:：]$/u, '');
}
