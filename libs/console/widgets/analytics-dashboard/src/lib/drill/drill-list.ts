import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AnalyticsDrillStatus } from '@console/entities/analytics';
import { Button, Spinner } from '@console/shared/ui';
import type { AnalyticsFormat } from '../analytics-format';
import type { DrillRow } from './drill-rows';

/**
 * What a drill-down lists (#783 S4, #1164): the rows behind a number, each opening its item or PR, with «Ещё» for the
 * next page. Shared by the panel on a Mac and the sheet on the phone; the frame around it is theirs.
 */
@Component({
  selector: 'tc-analytics-drill-list',
  imports: [Button, NgTemplateOutlet, RouterLink, Spinner],
  template: `
    @switch (status()) {
      @case ('error') {
        <div class="drill__note" role="alert" data-testid="analytics-drill-error">
          <p>{{ format().translate('analytics.drill.error') }}</p>
          <button tc-button size="sm" type="button" (click)="retried.emit()">
            {{ format().translate('analytics.error.retry') }}
          </button>
        </div>
      }
      @case ('ready') {
        @if (rows().length === 0) {
          <p class="drill__note" data-testid="analytics-drill-empty">
            {{ format().translate('analytics.drill.empty') }}
          </p>
        } @else {
          <ul class="drill__list" data-testid="analytics-drill-rows">
            @for (row of rows(); track row.id) {
              <li class="drill__item">
                @if (row.link; as link) {
                  <a class="drow" [routerLink]="link">
                    <ng-container *ngTemplateOutlet="cells; context: { $implicit: row }" />
                  </a>
                } @else {
                  <span class="drow">
                    <ng-container *ngTemplateOutlet="cells; context: { $implicit: row }" />
                  </span>
                }
                @if (row.runLink; as runLink) {
                  <a
                    class="drill__run"
                    data-testid="analytics-drill-run"
                    [routerLink]="runLink.path"
                    [queryParams]="runLink.queryParams"
                    [attr.aria-label]="row.runLabel"
                  >
                    {{ format().translate('analytics.drill.run') }}
                  </a>
                }
              </li>
            }
          </ul>
          @if (hasMore()) {
            <button
              tc-button
              variant="quiet"
              size="sm"
              type="button"
              class="drill__more"
              data-testid="analytics-drill-more"
              [disabled]="isLoadingMore()"
              (click)="more.emit()"
            >
              @if (isLoadingMore()) {
                <tc-spinner size="sm" />
              }
              {{ format().translate('analytics.drill.more') }}
            </button>
          }
          @if (note(); as text) {
            <p class="drill__note" data-testid="analytics-drill-truncated">{{ text }}</p>
          }
          @if (moreFailed()) {
            <p class="drill__note" role="alert">{{ format().translate('analytics.drill.moreError') }}</p>
          }
        }
      }
      @default {
        <p class="drill__note" role="status" data-testid="analytics-drill-loading">
          <tc-spinner size="sm" />{{ format().translate('analytics.drill.loading') }}
        </p>
      }
    }
    <ng-template #cells let-row>
      <span class="drow__key">{{ row.key }}</span>
      <span class="drow__title" dir="auto">{{ row.title }}</span>
      <span class="drow__value">
        @if (row.value.spoken; as spoken) {
          <span aria-hidden="true">{{ row.value.text }}</span
          ><span class="tc-sr-only">{{ spoken }}</span>
        } @else {
          {{ row.value.text }}
        }
      </span>
      @if (row.meta) {
        <span class="drow__meta" dir="auto">{{ row.meta }}</span>
      }
      @if (row.stages; as stages) {
        <span class="drow__stages" aria-hidden="true">
          @for (stage of stages; track $index) {
            <span
              class="drow__stage"
              [class]="'drow__stage--' + stage.tone"
              [style.flex-grow]="stage.share"
            ></span>
          }
        </span>
      }
    </ng-template>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      min-inline-size: 0;
    }

    .drill__list {
      display: flex;
      flex-direction: column;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .drill__item {
      display: flex;
      align-items: flex-start;
      gap: var(--space-2);
      border-block-end: var(--border-w) solid var(--border);
    }

    .drill__run {
      flex: none;
      margin-block-start: var(--space-3);
      padding: var(--space-1) var(--space-2);
      border-radius: var(--r-sm);
      color: var(--text-2);
      font-size: var(--fs-xs);
      text-decoration: none;
    }

    .drill__run:hover {
      background: var(--bg-sunken);
      color: var(--text);
    }

    .drill__run:focus-visible {
      outline: var(--focus-w) solid var(--focus);
    }

    .drow {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas:
        'key title value'
        'meta meta meta'
        'stages stages stages';
      gap: var(--space-1) var(--space-2);
      padding: var(--space-3) var(--space-2);
      border-radius: var(--r-sm);
      color: var(--text);
      text-decoration: none;
    }

    a.drow:hover {
      background: var(--bg-sunken);
    }

    a.drow:focus-visible {
      outline: var(--focus-w) solid var(--focus);
      outline-offset: calc(var(--focus-offset) * -1);
    }

    .drow__key {
      grid-area: key;
      color: var(--text-3);
      font-family: var(--font-mono);
      font-size: var(--fs-xs);
    }

    .drow__title {
      grid-area: title;
      overflow: hidden;
      font-size: var(--fs-sm);
      font-weight: var(--fw-medium);
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .drow__value {
      grid-area: value;
      font-size: var(--fs-sm);
      font-variant-numeric: tabular-nums;
    }

    .drow__meta {
      grid-area: meta;
      color: var(--text-3);
      font-size: var(--fs-xs);
    }

    .drow__stages {
      grid-area: stages;
      display: flex;
      gap: var(--border-w-strong);
      block-size: var(--space-1);
    }

    .drow__stage {
      flex-basis: 0;
      border-radius: var(--r-pill);
    }

    .drow__stage--plan {
      background: var(--night-chart-plan);
    }

    .drow__stage--build {
      background: var(--night-chart-build);
    }

    .drow__stage--check {
      background: var(--night-chart-check);
    }

    .drow__stage--other {
      background: var(--night-chart-other);
    }

    .drill__note {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2) var(--space-3);
      margin: 0;
      color: var(--text-3);
      font-size: var(--fs-sm);
    }

    .drill__note p {
      margin: 0;
    }

    .drill__more {
      align-self: flex-start;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnalyticsDrillList {
  readonly format = input.required<AnalyticsFormat>();
  readonly status = input.required<AnalyticsDrillStatus>();
  readonly rows = input.required<readonly DrillRow[]>();
  readonly hasMore = input(false);
  readonly isLoadingMore = input(false);
  /** «Ещё» failed: the rows shown stay, with a line saying the rest did not load. */
  readonly moreFailed = input(false);
  /** Said under the last page: a sprint's list cut short by the Worker's cap (#1242). */
  readonly note = input('');
  readonly more = output();
  readonly retried = output();
}
