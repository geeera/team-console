import { booleanAttribute, ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * An action chip (#1532): the kit's pill (`.tc-chip-pill`) that reports one tap through `action` — a suggested
 * reply, a quick filter preset. Unlike `ToggleChip` it holds no pressed state, so it carries no `aria-pressed`;
 * the projected words are its accessible name. Group a row of them in `tc-toggle-chip-group` and name the group.
 * The words may wrap: a translation longer than the column stays inside the pill.
 *
 * `off` (after `Button`/`ToggleChip`/`Switch`'s rule, #107, #1536): unavailable with a reason, never native
 * `disabled` — the chip stays focusable and readable, carries `aria-disabled="true"` and ignores a tap or Enter
 * (guarded here, not by the caller); the caller points `aria-describedby` at the visible reason it shows instead.
 *
 * ```html
 * <div tc-toggle-chip-group [attr.aria-label]="t('chat.suggest.label')">
 *   <button tc-action-chip type="button" [off]="off()" [attr.aria-describedby]="off() ? 'why' : null"
 *     (action)="fill(text)">{{ text }}</button>
 * </div>
 * ```
 */
@Component({
  selector: 'button[tc-action-chip]',
  template: `<ng-content />`,
  styleUrls: ['../chip-pill/chip-pill.css', './action-chip.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-action-chip tc-chip-pill',
    type: 'button',
    '[attr.aria-disabled]': 'off() ? "true" : null',
    '(click)': 'onClick($event)',
  },
})
export class ActionChip {
  /** Unavailable with a reason; see the class doc. The caller supplies the reason and points `aria-describedby`. */
  readonly off = input(false, { transform: booleanAttribute });

  /** The chip was tapped while available; never fires while `off`. */
  readonly action = output<void>();

  protected onClick(event: Event): void {
    if (this.off()) {
      event.preventDefault();
      return;
    }
    this.action.emit();
  }
}
