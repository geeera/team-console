import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StopWords, waitingStateOf } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { localUsdOf, TranslocoPipe } from '@console/shared/i18n';
import { Chip, Icon, ListRow, type ChipTone } from '@console/shared/ui';
import { safeGitHubUrl } from '@console/shared/utils';
import type { AccountStopJobDto } from '@shared/contracts';

/** The words and chip of one row; the sentence says the state, the chip only repeats it. */
interface RowState {
  readonly chip: 'waiting' | 'offline' | 'actions' | 'ended' | 'notStarted';
  readonly tone: ChipTone;
  readonly text: string;
}

/**
 * One job a stop cancelled (#1559): what is known of it in words, then what it was. A computer that is silent gets
 * «Что можно сделать», a GitHub Actions run its link.
 */
@Component({
  selector: 'tc-stop-job-row',
  imports: [Chip, Icon, ListRow, RouterLink, TranslocoPipe],
  template: `
    <tc-list-row align="start">
      <span tc-row-title class="job__state">{{ state().text }}</span>
      <div tc-row-detail class="job__detail">
        <span class="job__meta">{{ what() }}</span>
        @if (cost(); as cost) {
          <span class="job__meta">{{ cost }}</span>
        }
        @if (runUrl(); as url) {
          <a
            class="job__link"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="stop-run-link"
            [href]="url"
            >{{ 'stop.job.openRun' | transloco
            }}<span class="tc-sr-only"> {{ 'ui.frame.newTab' | transloco }}</span
            ><tc-icon name="external" size="sm"
          /></a>
        }
        @if (state().chip === 'offline') {
          <details class="job__help" data-testid="stop-help">
            <summary>
              <tc-icon class="job__closed" name="chevron-right" size="sm" />
              <tc-icon class="job__open" name="chevron-down" size="sm" />
              {{ 'stop.help.title' | transloco }}
            </summary>
            <ol class="job__steps">
              <li>{{ 'stop.help.wait' | transloco }}</li>
              <li>{{ 'stop.help.turnOff' | transloco }}</li>
              <li>
                {{ 'stop.help.disconnect' | transloco }}
                <a class="job__inline" routerLink="/settings/runners">{{
                  'stop.help.runners' | transloco
                }}</a>
              </li>
            </ol>
          </details>
        }
      </div>
      <tc-chip tc-row-trailing [tone]="state().tone">{{ 'stop.chip.' + state().chip | transloco }}</tc-chip>
    </tc-list-row>
  `,
  styleUrl: './stop-job-row.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The list item is the kit's row inside.
  host: { role: 'presentation' },
})
export class StopJobRow {
  private readonly words = inject(StopWords);
  private readonly projects = inject(ProjectsStore);

  readonly job = input.required<AccountStopJobDto>();
  readonly stoppedAt = input.required<string>();
  /** When the job was read: the wording never runs ahead of what the console knew. */
  readonly readAt = input.required<Date>();

  protected readonly runUrl = computed(() => safeGitHubUrl(this.job().actionsRunUrl));

  protected readonly state = computed((): RowState => {
    const job = this.job();
    const runner = job.runner?.name ?? '';
    switch (job.state) {
      case 'actions':
        return { chip: 'actions', tone: 'neutral', text: this.words.t('job.actions') };
      case 'ended':
        return {
          chip: 'ended',
          tone: 'success',
          text: this.words.t('job.ended', { runner, at: this.words.moment(job.endedAt ?? this.stoppedAt()) }),
        };
      case 'not-started':
        return {
          chip: 'notStarted',
          tone: 'neutral',
          text: this.words.t('job.notStarted', { at: this.words.moment(this.stoppedAt()) }),
        };
      case 'waiting':
        return this.waiting(job, runner);
    }
  });

  protected readonly what = computed(() => {
    const { kind, projectSlug, items } = this.job();
    return [
      this.words.kind(kind),
      this.projects.bySlug(projectSlug)?.displayName ?? projectSlug,
      ...items.map((item) => `#${item}`),
    ].join(' · ');
  });

  /** Unknown is said, never shown as zero; a job nobody had taken has no cost to speak of. */
  protected readonly cost = computed(() => {
    const { costUsd, state } = this.job();
    if (state === 'not-started') {
      return null;
    }
    return costUsd === null
      ? this.words.t('job.costUnknown')
      : this.words.t('job.cost', { cost: localUsdOf(costUsd, this.words.lang()) });
  });

  private waiting(job: AccountStopJobDto, runner: string): RowState {
    const known = waitingStateOf(job, this.readAt().getTime());
    if (known === 'online') {
      return { chip: 'waiting', tone: 'warning', text: this.words.t('job.online', { runner }) };
    }
    const seenAt = job.runner?.lastSeenAt ?? null;
    const silent =
      seenAt === null
        ? this.words.t('job.neverSeen', { runner })
        : this.words.t('job.offline', { runner, since: this.words.moment(seenAt) });
    const deadline = job.deadlineAt === null ? null : this.words.moment(job.deadlineAt);
    const rest =
      known === 'overdue' && deadline !== null
        ? [this.words.t('job.overdue', { deadline })]
        : [
            this.words.t('job.mayRun'),
            ...(deadline === null ? [] : [this.words.t('job.deadline', { deadline })]),
          ];
    return { chip: 'offline', tone: 'warning', text: [silent, ...rest].join(' ') };
  }
}
