import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  cardToneOf,
  dataAgeOf,
  idleSinceOf,
  limitCardKindOf,
  LimitsFormat,
  runnerTakesOf,
  windowRowsOf,
  type LimitWindowRow,
} from '@console/entities/runner-limits';
import { localUsdOf } from '@console/shared/i18n';
import { Chip, Icon, Meter, StatusCard, type ChipTone } from '@console/shared/ui';
import { RUNNER_LIMITS_REPORT_MIN_VERSION, type LimitsRunnerDto } from '@shared/contracts';
import { LimitsTrend } from './limits-trend';

const PRESENCE_TONES: Readonly<Record<LimitsRunnerDto['presence'], ChipTone>> = {
  online: 'success',
  paused: 'warning',
  offline: 'neutral',
};

/**
 * One runner on «Лимиты» (#1326 UX §5): presence and sign-in, what it takes now, each usage window as one sentence
 * (meter, %, state word, reset) with the data's age, and its week. An API-key runner shows its spend instead; a runner
 * below the reporting release says to update it. A percentage appears only when the runner reported one.
 */
@Component({
  selector: 'tc-runner-limits-card',
  imports: [Chip, Icon, LimitsTrend, Meter, RouterLink, StatusCard],
  templateUrl: './runner-limits-card.html',
  styleUrl: './runner-limits-card.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnerLimitsCard {
  private readonly format = inject(LimitsFormat);

  readonly runner = input.required<LimitsRunnerDto>();
  /** The time the page judges readings at; the page ticks it once a minute. */
  readonly now = input.required<Date>();

  protected readonly words = this.format.words;
  protected readonly kind = computed(() => limitCardKindOf(this.runner()));
  protected readonly rows = computed(() => windowRowsOf(this.runner(), this.now()));
  protected readonly tone = computed(() =>
    this.kind() === 'windows' ? (cardToneOf(this.rows()) ?? 'neutral') : 'neutral',
  );
  protected readonly idleSince = computed(() => idleSinceOf(this.rows(), this.now()));
  protected readonly age = computed(() => dataAgeOf(this.runner()));
  protected readonly presenceTone = computed(() => PRESENCE_TONES[this.runner().presence]);
  protected readonly minVersion = RUNNER_LIMITS_REPORT_MIN_VERSION;
  protected readonly titleId = computed(() => `tc-limits-runner-${this.runner().runnerId}`);

  protected takesText(): string {
    const words = this.words();
    const takes = runnerTakesOf(this.runner());
    if (takes.kind === 'nothing') {
      return words.t(`limits.runner.takesNothing.${takes.why}`);
    }
    return takes.sessions === 0
      ? words.t('limits.runner.takesWait')
      : words.t('limits.runner.takes', { n: takes.sessions, running: takes.running });
  }

  protected chipTone(row: LimitWindowRow): ChipTone {
    if (row.state === 'rejected' || (row.state === 'status-only' && row.status === 'rejected')) {
      return 'danger';
    }
    if (row.state === 'warning' || (row.state === 'status-only' && row.status === 'allowed_warning')) {
      return 'warning';
    }
    return row.state === 'known' || row.state === 'status-only' ? 'success' : 'neutral';
  }

  /** The line under the meter: the reset, and why there is no number when there is none. */
  protected subText(row: LimitWindowRow): string {
    const words = this.words();
    switch (row.state) {
      case 'unknown':
        return words.t('limits.window.noneYet');
      case 'not-limiting':
        return words.t('limits.window.notLimiting');
      case 'stale':
        return row.resetsAt === null
          ? words.t('limits.window.staleBodyNoReset')
          : words.t('limits.window.staleBody', { time: words.time(row.resetsAt) });
      case 'status-only':
        return `${words.reset(row.resetsAt, this.now())} · ${words.t('limits.window.noPercent')}`;
      default:
        return words.reset(row.resetsAt, this.now());
    }
  }

  /** The row as one sentence for a screen reader (UX §12). */
  protected rowSentence(row: LimitWindowRow): string {
    const words = this.words();
    const window = words.window(row.window);
    const status = words.status(row);
    const reset = words.reset(row.resetsAt, this.now());
    if (row.percent !== null) {
      return words.t('limits.window.sr', { window, percent: words.percent(row.percent), status, reset });
    }
    if (row.state === 'status-only') {
      return words.t('limits.window.srNoPercent', { window, status, reset });
    }
    return `${window}: ${status}. ${this.subText(row)}.`;
  }

  protected usd(value: number): string {
    return localUsdOf(value, this.words().lang);
  }
}
