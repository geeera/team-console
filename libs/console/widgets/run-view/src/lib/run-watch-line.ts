import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { jobWatchViewOf } from '@console/entities/orchestration';
import { localCompactNumberOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Chip, Meter } from '@console/shared/ui';
import type { JobDto } from '@shared/contracts';
import { LocalDurationPipe } from './duration';

/**
 * A job's context fill and stall state (#1320 S3, UX addendum S16/S17 to #1036): while held, a meter, «Контекст: 186
 * тыс. из 300 тыс. · сессия 2» and at most one chip; once final, «Сессий: 2 · перезапусков: 1 · напоминаний: 1» and
 * the danger chip of an escalated stall. Plain text, outside every live region: it changes on each poll and must not
 * be announced. The meter is decorative (the text carries the numbers) and never replays its grow animation.
 */
@Component({
  selector: 'tc-run-watch-line',
  imports: [Chip, LocalDurationPipe, Meter, TranslocoPipe],
  template: `
    @if (view(); as watch) {
      @if (watch.kind === 'live') {
        @if (watch.context; as context) {
          <tc-meter class="run-watch__meter" [value]="context.used" [max]="context.limit" />
          <span class="run-watch__text" data-testid="run-watch-context"
            >{{
              'run.watch.context' | transloco: { used: compact(context.used), limit: compact(context.limit) }
            }}
            @if (context.sessions > 1) {
              · {{ 'run.watch.session' | transloco: { n: context.sessions } }}
            }
          </span>
        }
        @if (watch.chip; as chip) {
          <tc-chip [tone]="chip.tone" data-testid="run-watch-chip" [attr.data-state]="chip.state">{{
            chip.key | transloco: { duration: (chip.silentForMs ?? 0 | localDuration), n: chip.nudges ?? 0 }
          }}</tc-chip>
        }
      } @else {
        @if (watch.counts; as counts) {
          <span class="run-watch__text" data-testid="run-watch-finished">{{
            'run.watch.finished'
              | transloco: { sessions: counts.sessions, restarts: counts.restarts, nudges: counts.nudges }
          }}</span>
        }
        @if (watch.isEscalated) {
          <tc-chip tone="danger" data-testid="run-watch-chip" data-state="escalated">{{
            'run.watch.state.escalated' | transloco
          }}</tc-chip>
        }
      }
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1) var(--space-2);
      min-inline-size: 0;
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    :host(.run-watch--none) {
      display: none;
    }

    .run-watch__meter {
      inline-size: var(--space-16);
    }

    /* The phone: the line takes its own row under the title, the meter full width above the text. */
    @media (max-width: 519.98px) {
      :host {
        display: flex;
        flex-basis: 100%;
      }

      .run-watch__meter {
        flex-basis: 100%;
        inline-size: 100%;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'run-watch', '[class.run-watch--none]': 'view() === null' },
})
export class RunWatchLine {
  private readonly transloco = inject(TranslocoService);

  readonly job = input.required<Pick<JobDto, 'state' | 'leaseUntil' | 'result' | 'watch'>>();
  /** The moment the view judges leases against: the last read, as the rest of the row. */
  readonly nowMs = input.required<number>();

  protected readonly view = computed(() => jobWatchViewOf(this.job(), this.nowMs()));

  protected compact(value: number): string {
    return localCompactNumberOf(value, this.transloco.getActiveLang());
  }
}
