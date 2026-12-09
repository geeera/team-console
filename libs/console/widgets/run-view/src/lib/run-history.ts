import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { RunHistoryStore } from '@console/entities/orchestration';
import { projectRunRouteOf } from '@console/entities/project';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';

/**
 * «Прошлые прогоны» (#1242): the project's earlier runs, newest first, each opening its story through `?run=`. The run
 * the view shows already is left out; with no earlier run, or while the list loads, nothing is drawn. Read once per
 * project, never polled: a run that ends joins the list on the next visit.
 */
@Component({
  selector: 'tc-run-history',
  imports: [Icon, LocalTimePipe, RouterLink, TranslocoPipe],
  providers: [RunHistoryStore],
  template: `
    @if (store.status() === 'error') {
      <p class="run-history__note" role="status" data-testid="run-history-error">
        <tc-icon name="alert" size="sm" />{{ 'run.history.error' | transloco }}
      </p>
    } @else if (earlier().length > 0) {
      <section class="run-history" aria-labelledby="tc-run-history" data-testid="run-history">
        <h2 id="tc-run-history" class="run-history__title">{{ 'run.history.title' | transloco }}</h2>
        <ul class="run-history__list">
          @for (run of earlier(); track run.runId) {
            <li>
              <a
                class="run-history__link"
                data-testid="run-history-link"
                [routerLink]="route()"
                [queryParams]="{ run: run.runId }"
              >
                <time [attr.datetime]="run.startedAt">{{ run.startedAt | localTime }}</time>
                <span class="run-history__steps">{{
                  'run.history.steps' | transloco: { n: run.steps }
                }}</span>
                <tc-icon name="chevron-right" size="sm" />
              </a>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    .run-history {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
    }

    .run-history__title {
      margin: 0;
      font-size: var(--fs-md);
      font-weight: var(--fw-semibold);
    }

    .run-history__list {
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .run-history__list > li + li {
      border-block-start: var(--border-w) solid var(--border);
    }

    .run-history__link {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-2);
      border-radius: var(--r-sm);
      color: var(--text);
      font-size: var(--fs-sm);
      text-decoration: none;
    }

    .run-history__link:hover {
      background: var(--bg-sunken);
    }

    .run-history__link:focus-visible {
      outline: var(--focus-w) solid var(--focus);
    }

    .run-history__steps {
      margin-inline-start: auto;
      color: var(--text-3);
    }

    .run-history__note {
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
export class RunHistoryList {
  protected readonly store = inject(RunHistoryStore);

  readonly slug = input.required<string>();

  protected readonly route = computed(() => projectRunRouteOf(this.slug()));
  protected readonly earlier = computed(() => (this.store.value() ?? []).filter((run) => !run.isLatest));

  constructor() {
    effect(() => {
      const slug = this.slug();
      untracked(() => void this.store.load(slug));
    });
  }
}
