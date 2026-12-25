import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink, type UrlTree } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { heroOf, LimitsFormat, RunnerLimitsStore } from '@console/entities/runner-limits';
import { teamLimitsLinkOf } from '@console/entities/team-config';
import { LimitPolicyEditor } from '@console/features/limit-policy';
import { NetworkStatus } from '@console/shared/api';
import { Banner, Button, Icon, List, ListRow, Monitor, StateBlock, StatusCard } from '@console/shared/ui';
import { LimitsTop } from './limits-top';
import { RunnerLimitsCard } from './runner-limits-card';

const MINUTE_MS = 60_000;

/**
 * The body of «Лимиты» (#1326 UX §4, §10): what the account runs at once and why, each runner's windows or spend, the
 * rule, and the week's most expensive tasks. Every state of §10 is here — loading at final size, nothing loaded,
 * forbidden, no runners (the rule still editable), a failed or offline refresh that keeps the numbers, a 429.
 */
@Component({
  selector: 'tc-limits-panel',
  imports: [
    Banner,
    Button,
    Icon,
    LimitPolicyEditor,
    LimitsTop,
    List,
    ListRow,
    Monitor,
    RouterLink,
    RunnerLimitsCard,
    StateBlock,
    StatusCard,
  ],
  templateUrl: './limits-panel.html',
  styleUrl: './limits-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LimitsPanel {
  protected readonly store = inject(RunnerLimitsStore);
  private readonly network = inject(NetworkStatus);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  protected readonly words = inject(LimitsFormat).words;
  /** «Бюджет проектов» (#1547 P1-4): the account's own run limits above, then each project's monthly money budget. */
  protected readonly projects = inject(ProjectsStore);

  /** `?runner=<id>`: that card's heading takes focus once the numbers are in. */
  readonly focusRunner = input<string | null>(null);

  private readonly editor = viewChild(LimitPolicyEditor);
  /** The moment readings are judged at, so ages and staleness move while the page stays open. */
  protected readonly now = signal(new Date());
  protected readonly hero = computed(() => {
    const data = this.store.data();
    return data === null ? null : heroOf(data);
  });
  protected readonly runners = computed(() => this.store.data()?.runners ?? []);
  protected readonly isOffline = computed(
    () => !this.network.online() || this.store.refreshFailure() === 'offline',
  );
  /**
   * «Бюджет проектов»'s `[link]`s, one `UrlTree` per project (each keeps `?focus=budget`, which a command-array
   * `link` would otherwise encode into the path): built once per `projects.active()` change rather than on every
   * change-detection pass over the list.
   */
  private readonly budgetLinks = computed(
    (): ReadonlyMap<string, UrlTree> =>
      new Map(
        this.projects.active().map((project) => {
          const { path, queryParams } = teamLimitsLinkOf(project.slug);
          return [project.slug, this.router.createUrlTree([path], { queryParams })] as const;
        }),
      ),
  );
  private hasFocusedRunner = false;

  constructor() {
    void this.projects.ready();
    const tick = setInterval(() => this.now.set(new Date()), MINUTE_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));
    effect(() => {
      const runnerId = this.focusRunner();
      const isReady = this.store.status() === 'ready';
      this.store.readAt();
      untracked(() => {
        this.now.set(new Date());
        if (runnerId !== null && isReady && !this.hasFocusedRunner) {
          this.hasFocusedRunner = true;
          afterNextRender(
            () => {
              const heading = document.getElementById(`tc-limits-runner-${runnerId}`);
              heading?.scrollIntoView({ block: 'start' });
              heading?.focus();
            },
            { injector: this.injector },
          );
        }
      });
    });
  }

  /** The route guard: an unsaved rule asks before the page goes. */
  confirmLeave(): Promise<boolean> {
    return this.editor()?.confirmLeave() ?? Promise.resolve(true);
  }

  protected refresh(): void {
    void this.store.refresh();
  }

  protected nowValue(): string {
    const hero = this.hero();
    const words = this.words();
    if (hero === null) {
      return '';
    }
    return hero.isWait ? words.t('limits.hero.nowWait') : words.plural('limits.hero.nowValue', hero.cap);
  }

  protected resetValue(): string {
    const reset = this.hero()?.nextReset ?? null;
    return reset === null
      ? this.words().t('limits.hero.resetUnknown')
      : this.words().reset(reset.at, this.now());
  }

  protected budgetLinkOf(slug: string): UrlTree | null {
    return this.budgetLinks().get(slug) ?? null;
  }
}
