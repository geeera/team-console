import { LiveAnnouncer } from '@angular/cdk/a11y';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import {
  offersRunnerCheck,
  RunnerCard,
  RunnersStore,
  runnerFailureKeyOf,
  type RunnerPolicyScope,
  type RunnerProjectOption,
} from '@console/entities/runner';
import { LimitsFormat, RunnerLimitsApi, runnerLimitLineOf } from '@console/entities/runner-limits';
import { AddRunner } from '@console/features/add-runner';
import { EnrolRunner } from '@console/features/enrol-runner';
import { ManageRunner } from '@console/features/manage-runner';
import { ProjectDispatchEditor } from '@console/features/project-dispatch';
import { RunnerPolicyEditor } from '@console/features/runner-policy';
import { teamSettingsUrlOf } from '@console/entities/team-config';
import { LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  Button,
  Field,
  Icon,
  injectRetryFocus,
  SectionIndex,
  type SectionIndexItem,
  Select,
  SplitSection,
  StateBlock,
} from '@console/shared/ui';
import {
  isRunnerScopeFixed,
  type LimitsRunnerDto,
  type PendingEnrolmentDto,
  type RunnerDto,
} from '@shared/contracts';

/**
 * `/settings/runners` (#464, ADR 0008 row 2-E part A): the account's runners — enrol a new one with a one-time
 * code, see each one's backend, version, presence and host, change the projects it may serve, revoke it — and the
 * placement policy, as the account default and per project, and per project whether its jobs run on these runners or
 * on GitHub Actions (#670). Owner-of-account only: anyone else is told so.
 */
@Component({
  selector: 'tc-runners-page',
  imports: [
    Button,
    Field,
    Icon,
    LocalTimePipe,
    ProjectDispatchEditor,
    RouterLink,
    RunnerCard,
    RunnerPolicyEditor,
    SectionIndex,
    Select,
    SplitSection,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './runners.page.html',
  styleUrls: ['../settings-subpage.css', './runners.page.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnersPage {
  protected readonly store = inject(RunnersStore);
  private readonly projectsStore = inject(ProjectsStore);
  private readonly addRunner = inject(AddRunner);
  private readonly enrol = inject(EnrolRunner);
  private readonly manage = inject(ManageRunner);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly restoreRetryFocus = injectRetryFocus(() => this.heading());
  private readonly limitsApi = inject(RunnerLimitsApi);
  private readonly limitsWords = inject(LimitsFormat).words;
  /** Each runner's «Лимиты» card data (#1326), read once per account; a failed read leaves the cards without the line. */
  private readonly limits = signal<ReadonlyMap<string, LimitsRunnerDto>>(new Map());

  protected readonly projects = computed((): readonly RunnerProjectOption[] =>
    this.projectsStore.active().map((project) => ({ slug: project.slug, displayName: project.displayName })),
  );
  protected readonly failureText = computed(() => {
    const failure = this.store.failure();
    return failure === null ? '' : this.transloco.translate(runnerFailureKeyOf(failure));
  });
  protected readonly accountScope = computed((): RunnerPolicyScope | null => {
    const account = this.store.account();
    return account === null ? null : { kind: 'account', accountId: account.id };
  });
  /** The project whose own policy is open in the editor; the first active project until the owner picks another. */
  private readonly pickedSlug = signal<string | null>(null);
  /** Settings › Team of the picked project: where an `access-source-hosted` refusal sends the owner (#688). */
  protected readonly teamUrl = computed(() => {
    const slug = this.projectSlug();
    return slug === null ? null : teamSettingsUrlOf(slug);
  });
  protected readonly projectOptions = computed(() =>
    this.projects().map((project) => ({ value: project.slug, label: project.displayName })),
  );
  protected readonly projectSlug = computed(() => {
    const picked = this.pickedSlug();
    const projects = this.projects();
    return picked !== null && projects.some((project) => project.slug === picked)
      ? picked
      : (projects[0]?.slug ?? null);
  });
  protected readonly projectScope = computed((): RunnerPolicyScope | null => {
    const slug = this.projectSlug();
    return slug === null ? null : { kind: 'project', slug };
  });

  /** The placement note, said once above both editors (#1423 S4b, UX audit B2); each Save names it. */
  protected readonly policyNoteId = 'runners-policy-note';

  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  /** The section index beside the sections from a 960 px column (#1423 S4b, O3), as on Settings › Team. */
  protected readonly sectionIndex = computed((): readonly SectionIndexItem[] => {
    this.lang();
    const entry = (id: string, key: string): SectionIndexItem => ({
      id,
      title: this.transloco.translate(key),
    });
    return [
      entry('runners-sec-machines', 'runners.machines'),
      ...(this.accountScope() === null ? [] : [entry('runners-sec-account', 'runners.policy.account')]),
      entry('runners-sec-project', 'runners.policy.project'),
      ...(this.projectSlug() === null ? [] : [entry('runners-sec-dispatch', 'runners.dispatch.title')]),
    ];
  });

  /** #797: a hosted or Actions runner keeps the scope the console gave it; its card shows «Изменить проекты» locked. */
  protected readonly isScopeFixed = isRunnerScopeFixed;

  /** #1062: «Проверить» on the card of a live self-hosted runner; the Worker refuses any other as unsupported. */
  protected readonly offersCheck = offersRunnerCheck;

  /** A saved account default changes what a project on the default runs on: its editor reads it again. */
  protected readonly accountRevision = signal(0);

  constructor() {
    void this.store.load();
    void this.projectsStore.ready();
    afterNextRender(() => this.heading().nativeElement.focus());
    effect(() => {
      const accountId = this.store.account()?.id ?? null;
      untracked(() => void this.readLimits(accountId));
    });
  }

  /** The index's link: bring the section's heading to the top and focus it, so reading goes on from there. */
  protected goToSection(id: string): void {
    const heading = this.host.nativeElement.querySelector<HTMLElement>(`#${id} .subpage__target`);
    // jsdom has no scrollIntoView.
    heading?.scrollIntoView?.({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }

  /** «Лимиты Claude: 5 часов — 62 %, сброс в 18:00» on a subscription runner's card; `null` for no line. */
  protected limitLine(runner: RunnerDto): string | null {
    const limits = this.limits().get(runner.id);
    if (limits === undefined || limits.signIn !== 'subscription') {
      return null;
    }
    const words = this.limitsWords();
    const now = new Date();
    const row = runnerLimitLineOf(limits, now);
    if (row === null) {
      return words.t('limits.runnerLineNone');
    }
    const window = words.window(row.window);
    const reset = words.reset(row.resetsAt, now);
    return row.percent === null
      ? words.t('limits.runnerLineStatus', { window, status: words.status(row), reset })
      : words.t('limits.runnerLine', { window, percent: words.percent(row.percent), reset });
  }

  private async readLimits(accountId: string | null): Promise<void> {
    if (accountId === null) {
      this.limits.set(new Map());
      return;
    }
    const read = await this.limitsApi.get(accountId);
    if (read.ok && this.store.account()?.id === accountId) {
      this.limits.set(new Map(read.value.runners.map((runner) => [runner.runnerId, runner])));
    }
  }

  protected async reload(): Promise<void> {
    await this.store.load();
    this.restoreRetryFocus();
  }

  protected accountPolicySaved(): void {
    this.accountRevision.update((revision) => revision + 1);
  }

  protected pickProject(slug: string): void {
    this.pickedSlug.set(slug);
  }

  /**
   * «Подключить раннер» (#634 PR 4): the wizard for a Mac. Linux hands over to the one-time-code dialog with what the
   * owner typed (decision 1), and «Выбрать проекты» opens the new runner's scope editor: the page composes the two
   * features, neither imports the other.
   */
  protected async enrolRunner(): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.addRunner.open({
      accountId: account.id,
      projects: this.projects(),
      releaseVersion: this.store.release().version,
    });
    switch (outcome.kind) {
      case 'closed':
        if (outcome.enrolled) {
          await this.store.load();
        }
        return;
      case 'code': {
        const { name, projectScope, allowedProjects } = outcome;
        const issued = await this.enrol.open({
          accountId: account.id,
          projects: this.projects(),
          prefill: { name, projectScope, allowedProjects },
        });
        if (issued) {
          // The runner appears once it has run `enrol` on its host; a fresh read shows it then.
          void this.store.load();
        }
        return;
      }
      case 'pick-projects': {
        await this.store.load();
        const runner = this.store.runners().find((row) => row.id === outcome.runnerId);
        if (runner !== undefined && !isRunnerScopeFixed(runner)) {
          await this.editProjects(runner);
        }
        return;
      }
    }
  }

  protected async editProjects(runner: RunnerDto): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const updated = await this.manage.editProjects({
      accountId: account.id,
      runner,
      projects: this.projects(),
    });
    if (updated !== null) {
      this.store.apply(updated);
    }
  }

  /** The locked «Изменить проекты» says why on a press instead of opening a save the Worker would refuse. */
  protected sayScopeFixed(): void {
    void this.announcer.announce(this.transloco.translate('runners.err.scopeFixed'), 'polite');
  }

  protected async check(runner: RunnerDto): Promise<void> {
    const account = this.store.account();
    if (account !== null) {
      await this.manage.check({ accountId: account.id, runner });
    }
  }

  protected async revoke(runner: RunnerDto): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.manage.revoke({ accountId: account.id, runner });
    if (outcome.kind === 'revoked') {
      this.store.apply(outcome.runner);
      void this.announcer.announce(
        this.transloco.translate('runners.revoke.done', { name: outcome.runner.name }),
        'polite',
      );
    } else if (outcome.kind === 'stale') {
      void this.store.load();
    }
  }

  protected async clearSuspect(runner: RunnerDto): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.manage.clearSuspect({ accountId: account.id, runner });
    if (outcome.kind === 'cleared') {
      this.store.apply(outcome.runner);
      void this.announcer.announce(
        this.transloco.translate('runners.suspect.done', { name: outcome.runner.name }),
        'polite',
      );
    } else if (outcome.kind === 'stale') {
      void this.store.load();
    }
  }

  protected async claimEnroller(runner: RunnerDto): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.manage.claimEnroller({ accountId: account.id, runner });
    if (outcome.kind === 'claimed') {
      this.store.apply(outcome.runner);
      void this.announcer.announce(
        this.transloco.translate('runners.enroller.done', { name: outcome.runner.name }),
        'polite',
      );
    } else if (outcome.kind === 'stale') {
      void this.store.load();
    }
  }

  protected async withdrawEnrolment(enrolment: PendingEnrolmentDto): Promise<void> {
    const account = this.store.account();
    if (account === null) {
      return;
    }
    const outcome = await this.manage.withdrawEnrolment(account.id, enrolment);
    if (outcome.kind === 'withdrawn') {
      this.store.dropPendingEnrolment(enrolment.id);
      void this.announcer.announce(
        this.transloco.translate('runners.pending.withdrawn', { name: enrolment.name }),
        'polite',
      );
    } else if (outcome.kind === 'stale') {
      void this.store.load();
    }
  }
}
