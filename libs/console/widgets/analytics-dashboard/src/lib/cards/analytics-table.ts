import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';

export interface AnalyticsTableRow {
  /** The row's header cell (`<th scope="row">`): the bucket, the sprint, the role. */
  readonly head: string;
  readonly cells: readonly string[];
}

/**
 * The «Таблицей» twin of a chart (#783): a real table with the same numbers the chart draws. A table wider than its
 * card scrolls sideways, and then it is a focusable region named by its caption so a keyboard can scroll it (axe
 * `scrollable-region-focusable`); one that fits adds no tab stop.
 */
@Component({
  selector: 'tc-analytics-table',
  host: {
    '[attr.tabindex]': 'isScrollable() ? 0 : null',
    '[attr.role]': "isScrollable() ? 'region' : null",
    '[attr.aria-label]': 'isScrollable() ? caption() : null',
  },
  template: `
    <table class="table">
      <caption>
        {{
          caption()
        }}
      </caption>
      @if (columns().length > 0) {
        <thead>
          <tr>
            @for (column of columns(); track $index; let first = $first) {
              <th scope="col" [class.table__num]="!first">{{ column }}</th>
            }
          </tr>
        </thead>
      }
      <tbody>
        @for (row of rows(); track $index) {
          <tr>
            <th scope="row">{{ row.head }}</th>
            @for (cell of row.cells; track $index) {
              <td class="table__num">{{ cell }}</td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
  styles: `
    :host {
      display: block;
      overflow-x: auto;
    }

    .table {
      inline-size: 100%;
      border-collapse: collapse;
      font-size: var(--fs-sm);
    }

    caption {
      padding-block-end: var(--space-2);
      font-weight: var(--fw-semibold);
      text-align: start;
    }

    th,
    td {
      padding: var(--space-2);
      border-block-end: var(--border-w) solid var(--border);
      text-align: start;
      white-space: nowrap;
    }

    thead th {
      color: var(--text-2);
      font-size: var(--fs-xs);
      font-weight: var(--fw-medium);
    }

    tbody th {
      font-weight: var(--fw-regular);
    }

    .table__num {
      font-variant-numeric: tabular-nums;
      text-align: end;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnalyticsTable {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly isScrollable = signal(false);

  constructor() {
    const destroyRef = inject(DestroyRef);
    // New rows or columns can widen the table while neither box resizes, so every render of them measures (#1221).
    afterRenderEffect(() => {
      this.rows();
      this.columns();
      untracked(() => this.measure());
    });
    afterNextRender(() => {
      const element = this.host.nativeElement;
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(element);
      // Rows can widen the table without resizing the host.
      const table = element.firstElementChild;
      if (table !== null) {
        observer.observe(table);
      }
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  readonly caption = input.required<string>();
  /** The header row, the row-header column first; empty for a two-column list of named values. */
  readonly columns = input<readonly string[]>([]);
  readonly rows = input.required<readonly AnalyticsTableRow[]>();

  private measure(): void {
    const element = this.host.nativeElement;
    this.isScrollable.set(element.scrollWidth > element.clientWidth);
  }
}
