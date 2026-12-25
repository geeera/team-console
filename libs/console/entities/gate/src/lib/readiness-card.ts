import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, Chip, Icon, LiveDot, type IconName } from '@console/shared/ui';
import {
  READINESS_TONE,
  readinessKeyOf,
  type Readiness,
  type ReadinessCheckStatus,
  type ReadinessKind,
} from './readiness.model';

const CHECK_ICON: Readonly<Record<ReadinessCheckStatus, IconName>> = {
  passed: 'check',
  changes: 'alert',
  failed: 'x',
  older: 'refresh',
  waiting: 'clock',
  running: 'hourglass',
  'not-needed': 'minus',
  unknown: 'question',
  unconfirmed: 'question',
};

/**
 * The readiness card of the PR page (#1556 slice 1): can this PR go in, and if not, what is missing, in the owner's
 * words. The gate's English never shows here; it stays in the developer details. One polite live region says a
 * change of state after the first answer, never the first answer itself and never a re-read that changed nothing.
 * There is no merge action in this slice: the console does not merge yet.
 */
@Component({
  selector: 'tc-readiness-card',
  imports: [Button, Callout, Chip, Icon, LiveDot, TranslocoPipe],
  templateUrl: './readiness-card.html',
  styleUrl: './readiness-card.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-readiness' },
})
export class ReadinessCard {
  /** `null` while the first read is on its way. */
  readonly readiness = input.required<Readiness | null>();
  /** The PR's target branch, as the conflict sentence names it. */
  readonly base = input<string>('');
  /** The automatic re-reads while CI runs have stopped (20 min): the owner refreshes by hand. */
  readonly autoRefreshOver = input(false);
  /** A retry is on its way. */
  readonly retrying = input(false);
  readonly retry = output();

  protected readonly tone = computed(() => {
    const readiness = this.readiness();
    return readiness === null ? 'neutral' : READINESS_TONE[readiness.kind];
  });
  protected readonly checkIcon = CHECK_ICON;
  /** What the live region says: a new state's status line, or that only the list of reasons changed. */
  protected readonly announced = signal<ReadinessKind | 'reasons' | null>(null);
  private lastKey: string | null = null;
  private lastKind: ReadinessKind | null = null;

  constructor() {
    effect(() => {
      const readiness = this.readiness();
      if (readiness === null) {
        return;
      }
      const key = readinessKeyOf(readiness);
      untracked(() => {
        if (this.lastKey !== null && this.lastKey !== key) {
          this.announced.set(readiness.kind === this.lastKind ? 'reasons' : readiness.kind);
        }
        this.lastKey = key;
        this.lastKind = readiness.kind;
      });
    });
  }
}
