import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  goalCountTextOf,
  GoalStore,
  inTheWayCountOf,
  mismatchCountOf,
  type GoalCount,
} from '@console/entities/goal';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoService } from '@console/shared/i18n';
import { injectRetryFocus } from '@console/shared/ui';
import { GoalScreen, type GoalScreenProject } from './goal-screen';

/**
 * `/p/:slug/goal` (#1324): the goal screen of one project, read through its own `GoalStore` and kept fresh while the
 * page is visible (§8). Обновить reads at once and announces the result once; a timed poll announces nothing.
 * Повторить after a failed first read moves focus to the heading once the screen is back.
 */
@Component({
  selector: 'tc-goal-view',
  imports: [GoalScreen],
  providers: [GoalStore],
  template: `
    <tc-goal-screen
      [project]="project()"
      [goal]="store.goal()"
      [status]="store.status()"
      [failure]="store.failure()"
      [retryAt]="store.retryAt()"
      [isOnline]="network.online()"
      [refreshing]="refreshing()"
      [announcement]="announcement()"
      (refresh)="refresh()"
      (retry)="retry()"
    />
  `,
  styles: `
    :host {
      display: block;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalView {
  protected readonly store = inject(GoalStore);
  protected readonly network = inject(NetworkStatus);
  private readonly transloco = inject(TranslocoService);
  private readonly screen = viewChild(GoalScreen);

  readonly project = input.required<GoalScreenProject>();
  // A registry refresh hands over an equal project: only a new slug starts a new read.
  private readonly slug = computed(() => this.project().slug);

  protected readonly refreshing = signal(false);
  protected readonly announcement = signal('');
  private readonly restoreRetryFocus = injectRetryFocus(() => this.screen()?.headingElement());

  constructor() {
    const destroyRef = inject(DestroyRef);
    let stop: (() => void) | null = null;
    effect(() => {
      const slug = this.slug();
      untracked(() => {
        stop?.();
        this.announcement.set('');
        stop = this.store.watch(slug);
      });
    });
    destroyRef.onDestroy(() => stop?.());
  }

  focusHeading(): void {
    this.screen()?.focusHeading();
  }

  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    this.announcement.set('');
    await this.store.refresh();
    this.refreshing.set(false);
    const goal = this.store.goal();
    // A failed refresh speaks through its banner (role=status); only a fresh read is announced.
    if (goal !== null && this.store.failure() === null) {
      this.announcement.set(
        this.transloco.translate('goal.refreshed', {
          inTheWay: this.countText(inTheWayCountOf(goal)),
          mismatches: this.countText(mismatchCountOf(goal)),
        }),
      );
    }
  }

  /** Focus goes back to the new Повторить, or to the heading once the screen is there (`injectRetryFocus`). */
  protected async retry(): Promise<void> {
    await this.store.refresh();
    this.restoreRetryFocus();
  }

  private countText(count: GoalCount): string {
    return goalCountTextOf(
      count,
      (key, params) => this.transloco.translate(key, params),
      this.transloco.getActiveLang(),
    );
  }
}
