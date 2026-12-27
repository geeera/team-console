import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  untracked,
  viewChild,
} from '@angular/core';
import {
  accountStopGroupsOf,
  AccountStopReader,
  AccountStopsStore,
  isStopped,
  mayStillRun,
  StopWords,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { ResumeWork, StopEverything } from '@console/features/stop-account';
import { NetworkStatus } from '@console/shared/api';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Banner, Button, Icon, List, ListRow, StateBlock } from '@console/shared/ui';
import { type AccountMembershipDto, type AccountStopPersonDto } from '@shared/contracts';
import { StopJobRow } from './stop-job-row';

/** claude.ai's own list of sessions: the only place such a session can be stopped. */
export const CLAUDE_SESSIONS_URL = 'https://claude.ai/code';

/** What the account's work does: `resumed` while the lifted stop still has something to say here. */
type StopView = 'stopped' | 'resumed' | 'running';

/**
 * One account's stop (#1559): what was cancelled and what each computer said, what the stop holds, and, last, the way
 * back. It never says that everything has stopped: only a computer's own report ends a job here.
 */
@Component({
  selector: 'tc-stop-panel',
  imports: [Banner, Button, Icon, List, ListRow, LocalTimePipe, StateBlock, StopJobRow, TranslocoPipe],
  templateUrl: './stop-panel.html',
  styleUrl: './stop-panel.css',
  providers: [AccountStopReader],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StopPanel {
  private readonly stops = inject(AccountStopsStore);
  private readonly stopEverything = inject(StopEverything);
  private readonly resumeWork = inject(ResumeWork);
  private readonly projects = inject(ProjectsStore);
  private readonly injector = inject(Injector);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  protected readonly reader = inject(AccountStopReader);
  protected readonly words = inject(StopWords);
  protected readonly network = inject(NetworkStatus);
  protected readonly claudeUrl = CLAUDE_SESSIONS_URL;

  readonly account = input.required<AccountMembershipDto>();
  /** One of several owned accounts: its heading names it, one level lower. */
  readonly named = input(false);

  private readonly accountId = computed(() => this.account().id);
  protected readonly details = this.reader.details;

  protected readonly view = computed((): StopView => {
    // The shell's state is as new as the last read or press here, so a press shows before the details are read.
    if (isStopped(this.account())) {
      return 'stopped';
    }
    const details = this.details();
    if (details === null) {
      return 'running';
    }
    // A page that saw it stopped, or a cancelled job that may still be running: after a reload it is listed too.
    const now = this.readAt().getTime();
    return details.id === this.reader.seenOpen() || details.jobs.some((job) => mayStillRun(job, now))
      ? 'resumed'
      : 'running';
  });
  /** The details belong to the stop shown: none of an older one under a stop pressed a moment ago. */
  protected readonly shown = computed(() => {
    const details = this.details();
    const at = this.account().stoppedAt ?? null;
    return details === null || (at !== null && details.stoppedAt !== at) ? null : details;
  });
  protected readonly groups = computed(() => accountStopGroupsOf(this.shown()?.jobs ?? []));
  protected readonly readAt = computed(() => this.reader.readAt() ?? new Date());

  protected readonly title = computed(() => {
    const name = this.named() ? 'named' : 'title';
    return this.words.t(`page.${this.view()}.${name}`, { account: this.account().name });
  });

  protected readonly who = computed((): string | null => {
    const details = this.shown();
    if (details === null) {
      const at = this.account().stoppedAt ?? null;
      return at === null ? null : this.words.t('page.stoppedAt', { when: this.words.when(at) });
    }
    if (this.view() === 'running') {
      return this.words.t('page.last', { when: this.words.when(details.stoppedAt) });
    }
    if (details.resumedAt !== null) {
      return this.byWhom('resumed', details.resumedBy, details.resumedAt);
    }
    const pressed = this.stops.pressed().get(this.accountId());
    return this.byWhom(
      pressed?.id === details.id && pressed.wasOpen ? 'already' : 'stopped',
      details.stoppedBy,
      details.stoppedAt,
    );
  });

  protected readonly summary = computed((): string => {
    const details = this.shown();
    if (details === null) {
      return '';
    }
    if (details.jobCount === 0) {
      return this.view() === 'stopped' ? this.words.t('page.nothingRan') : '';
    }
    const { waiting, actions, ended, notStarted } = this.groups();
    return (
      [
        ['cancelled', details.jobCount],
        ['ended', ended.length],
        ['waiting', waiting.length],
        ['actions', actions.length],
        ['notStarted', notStarted.length],
      ] as const
    )
      .filter(([, n]) => n > 0)
      .map(([key, n]) => this.words.t(`summary.${key}`, { n }))
      .join(' ');
  });

  /** One polite announcement per read that changed something. */
  protected readonly announcement = computed(() => {
    const news = this.reader.news();
    if (news === null) {
      return '';
    }
    const answered = this.words.t('news.ended', { runners: news.runners.join(', '), n: news.ended });
    if (news.stillWaiting > 0) {
      return `${answered} ${this.words.t('news.waiting', { n: news.stillWaiting })}`;
    }
    const rest =
      news.inActions === 0 ? this.words.t('news.all') : this.words.t('news.actions', { n: news.inActions });
    return `${answered} ${rest}`;
  });

  /** The page's one action stands by the title; a resume needs the stop it lifts, so it waits for the first read. */
  protected readonly canResume = computed(() => this.view() === 'stopped' && this.shown() !== null);
  protected readonly canStop = computed(
    () => this.view() === 'running' && this.stops.isOffered() && this.reader.status() === 'ready',
  );
  protected readonly stopFailure = computed(() => this.stops.stopFailures().get(this.accountId()) ?? null);

  constructor() {
    effect(() => {
      const accountId = this.accountId();
      untracked(() => void this.reader.start(accountId));
    });
  }

  focusHeading(): void {
    afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
  }

  protected nameOf(slug: string): string {
    return this.projects.bySlug(slug)?.displayName ?? slug;
  }

  protected refresh(): void {
    void this.reader.refresh();
  }

  protected async stop(): Promise<void> {
    if (await this.stopEverything.open()) {
      this.focusHeading();
      await this.reader.refresh();
    }
  }

  protected async resume(): Promise<void> {
    const details = this.shown();
    if (details === null || !this.network.online()) {
      return;
    }
    const isResumed = await this.resumeWork.open(this.account(), details);
    if (isResumed) {
      this.focusHeading();
    }
    // Also after a cancel: a refusal may have said that the page is out of date.
    await this.reader.refresh();
  }

  private byWhom(
    act: 'stopped' | 'already' | 'resumed',
    person: AccountStopPersonDto | null,
    at: string,
  ): string {
    const when = this.words.when(at);
    if (person?.you === true) {
      return this.words.t(`page.by.${act}.you`, { when });
    }
    const name = person?.name ?? null;
    return name === null
      ? this.words.t(`page.by.${act}.unknown`, { when })
      : this.words.t(`page.by.${act}.name`, { when, name });
  }
}
