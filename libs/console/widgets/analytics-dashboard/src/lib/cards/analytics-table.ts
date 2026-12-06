import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export interface AnalyticsTableRow {
  /** The row's header cell (`<th scope="row">`): the bucket, the sprint, the role. */
  readonly head: string;
  readonly cells: readonly string[];
}

/** The «Таблицей» twin of a chart (#783): a real table with the same numbers the chart draws. */
@Component({
  selector: 'tc-analytics-table',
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
  readonly caption = input.required<string>();
  /** The header row, the row-header column first; empty for a two-column list of named values. */
  readonly columns = input<readonly string[]>([]);
  readonly rows = input.required<readonly AnalyticsTableRow[]>();
}
