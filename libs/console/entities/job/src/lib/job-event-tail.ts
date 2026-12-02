import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Chip, type ChipTone } from '@console/shared/ui';
import type { JobEventDto, JobEventLevel } from '@shared/contracts';
import { jobEventTextOf } from './job.model';

const LEVEL_TONES: Readonly<Record<JobEventLevel, ChipTone>> = {
  info: 'neutral',
  warn: 'warning',
  error: 'danger',
};

/** The tail of the log a job shows; the store keeps a little more. */
export const JOB_CARD_EVENTS_SHOWN = 20;

/**
 * The last events of a job (#464; the run view's running job, #1036): time, kind, level and the runner's line as plain
 * text, never markup. A list, never a live region: a log is read, not announced. Renders nothing without events.
 */
@Component({
  selector: 'tc-job-event-tail',
  imports: [Chip, LocalTimePipe, TranslocoPipe],
  template: `
    @if (shown().length > 0) {
      <ol
        class="job-events"
        data-testid="job-events"
        [attr.aria-label]="label() ?? ('jobs.card.events' | transloco)"
      >
        @for (event of shown(); track event.seq) {
          <li class="job-events__event" data-testid="job-event" [attr.data-kind]="event.kind">
            <time class="job-events__at" [attr.datetime]="event.at">{{ event.at | localTime }}</time>
            <span class="job-events__kind">{{ 'jobs.event.' + event.kind | transloco }}</span>
            @if (event.level !== 'info') {
              <tc-chip [tone]="levelTone(event.level)">{{ 'jobs.level.' + event.level | transloco }}</tc-chip>
            }
            @if (textOf(event); as text) {
              <span class="job-events__text" dir="auto">{{ text }}</span>
            }
          </li>
        }
      </ol>
    }
  `,
  styles: `
    .job-events {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: var(--fs-sm);
    }

    .job-events__event {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: var(--space-2);
    }

    .job-events__at {
      color: var(--text-2);
    }

    .job-events__text {
      flex-basis: 100%;
      overflow-wrap: anywhere;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JobEventTail {
  readonly events = input<readonly JobEventDto[]>([]);
  /** The list's accessible name; `jobs.card.events` when none is given. */
  readonly label = input<string | null>(null);

  protected readonly shown = computed(() => this.events().slice(-JOB_CARD_EVENTS_SHOWN));

  protected textOf(event: JobEventDto): string | null {
    return jobEventTextOf(event);
  }

  protected levelTone(level: JobEventLevel): ChipTone {
    return LEVEL_TONES[level];
  }
}
