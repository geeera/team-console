import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import type { ScheduleDto } from '@shared/contracts';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import { ScheduleApi } from './schedule.api';
import { scheduleLineOf } from './schedule.model';

/**
 * The run view's schedule line (#1037 AC 6): the next scheduled start, or why the last slot started nothing. Read
 * once per project; a failed read or an off schedule draws nothing, since the line is a hint, never a state.
 */
@Component({
  selector: 'tc-schedule-line',
  imports: [Icon, LocalDayPipe, LocalTimePipe, TranslocoPipe],
  template: `
    @if (line(); as view) {
      <p class="schedule-line" data-testid="schedule-line" [attr.data-kind]="view.kind">
        <tc-icon [name]="view.kind === 'next' ? 'clock' : 'alert'" size="sm" />
        @if (view.kind === 'next') {
          <span>{{
            'schedule.line.next' | transloco: { day: (view.at | localDay), at: (view.at | localTime) }
          }}</span>
        } @else {
          <span>{{
            'schedule.line.skipped'
              | transloco
                : {
                    day: (view.at | localDay),
                    at: (view.at | localTime),
                    reason: ('schedule.outcome.' + view.outcome | transloco),
                  }
          }}</span>
        }
      </p>
    }
  `,
  styles: `
    .schedule-line {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      margin: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScheduleLine {
  private readonly api = inject(ScheduleApi);

  readonly slug = input.required<string>();

  private readonly schedule = signal<ScheduleDto | null>(null);
  protected readonly line = computed(() => {
    const schedule = this.schedule();
    return schedule === null ? null : scheduleLineOf(schedule);
  });

  constructor() {
    effect(() => {
      const slug = this.slug();
      untracked(() => void this.load(slug));
    });
  }

  private async load(slug: string): Promise<void> {
    this.schedule.set(null);
    const result = await this.api.read(slug);
    if (slug === this.slug() && result.ok) {
      this.schedule.set(result.value);
    }
  }
}
