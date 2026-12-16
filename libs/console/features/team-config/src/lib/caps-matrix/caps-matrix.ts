import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { CAP_MODES, TEAM_CONFIG_BOUNDS, type CapMode } from '@shared/contracts';
import type { TeamDraft } from '@console/entities/team-config';
import { NumberField } from '../editor/number-field';

export type CapKey = 'dev_tasks' | 'parallel_devs';

/** One edit of a cell, the same `{path, value}` the page's other numbers report. */
export interface CapEdit {
  readonly path: string;
  readonly value: number | null;
}

export interface CapTyped {
  readonly path: string;
  readonly isInvalid: boolean;
}

/**
 * «Разработчики по режимам» as one matrix (#1423 S4a, UX audit B1/R2): the three sprint modes by «задач за запуск» and
 * «разработчиков сразу», six numbers in one small table instead of six full-width rows. Each cell is a compact
 * `tc-team-number`: named by its row and column for assistive tech, its own range error under it, the page's 422
 * error by path. The phone keeps the table; it is three narrow columns.
 */
@Component({
  selector: 'tc-caps-matrix',
  imports: [NumberField, TranslocoPipe],
  template: `
    <table class="caps" data-testid="caps-matrix">
      <caption class="caps__caption">
        {{
          'teamConfig.rules.caps.title' | transloco
        }}
      </caption>
      <thead>
        <tr>
          <td class="caps__corner"></td>
          @for (key of keys; track key) {
            <th scope="col" class="caps__col">{{ 'teamConfig.field.caps.' + key | transloco }}</th>
          }
        </tr>
      </thead>
      <tbody>
        @for (mode of modes; track mode) {
          <tr>
            <th scope="row" class="caps__row">{{ 'teamConfig.rules.caps.' + mode | transloco }}</th>
            @for (key of keys; track key) {
              <td class="caps__cell">
                <tc-team-number
                  compact
                  [path]="pathOf(mode, key)"
                  [label]="labelOf()(mode, key)"
                  [value]="caps()[mode][key]"
                  [min]="boundsOf(key).min"
                  [max]="boundsOf(key).max"
                  [readOnly]="readOnly()"
                  [epoch]="epoch()"
                  [rangeText]="rangeOf(key)"
                  [error]="errorOf()(pathOf(mode, key))"
                  (valueChange)="edited.emit({ path: pathOf(mode, key), value: $event })"
                  (typedInvalid)="typed.emit({ path: pathOf(mode, key), isInvalid: $event })"
                />
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
  styleUrl: './caps-matrix.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CapsMatrix {
  readonly caps = input.required<TeamDraft['caps']>();
  readonly readOnly = input(false);
  readonly epoch = input(0);
  /** A cell's accessible name, «Обычный: задач за запуск», worded by the page. */
  readonly labelOf = input.required<(mode: CapMode, key: CapKey) => string>();
  /** The range error, worded by the page from the bounds. */
  readonly rangeTextOf = input.required<(min: number, max: number) => string>();
  /** The page's error for a path (a 422), or `null`. */
  readonly errorOf = input.required<(path: string) => string | null>();

  readonly edited = output<CapEdit>();
  readonly typed = output<CapTyped>();

  protected readonly modes = CAP_MODES;
  protected readonly keys: readonly CapKey[] = ['dev_tasks', 'parallel_devs'];

  protected pathOf(mode: CapMode, key: CapKey): string {
    return `caps.${mode}.${key}`;
  }

  protected boundsOf(key: CapKey): { readonly min: number; readonly max: number } {
    return key === 'dev_tasks' ? TEAM_CONFIG_BOUNDS.devTasks : TEAM_CONFIG_BOUNDS.parallelDevs;
  }

  protected rangeOf(key: CapKey): string {
    const { min, max } = this.boundsOf(key);
    return this.rangeTextOf()(min, max);
  }
}
