import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * An action chip (#1532): the kit's pill (`.tc-chip-pill`) as a plain `button` that does one thing when tapped —
 * a suggested reply, a quick filter preset. Unlike `ToggleChip` it holds no state, so it carries no `aria-pressed`;
 * the projected words are its accessible name. Group a row of them in `tc-toggle-chip-group` and name the group.
 * The words may wrap: a translation longer than the column stays inside the pill.
 *
 * ```html
 * <div tc-toggle-chip-group [attr.aria-label]="t('chat.suggest.label')">
 *   <button tc-action-chip type="button" (click)="fill(text)">{{ text }}</button>
 * </div>
 * ```
 */
@Component({
  selector: 'button[tc-action-chip]',
  template: `<ng-content />`,
  styleUrls: ['../chip-pill/chip-pill.css', './action-chip.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-action-chip tc-chip-pill', type: 'button' },
})
export class ActionChip {}
