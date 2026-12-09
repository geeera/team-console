import { booleanAttribute, ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * A few mutually exclusive values side by side (#107: Feature / Bug / Chore), drawn as inked segments over a native
 * radio group: the browser keeps the semantics — one Tab stop, arrow keys move the choice, the legend names the
 * group. An optional `[tc-segmented-hint]` line under the segments says what the chosen value means; point each
 * input's `aria-describedby` at it.
 *
 * `off` (after `Switch`'s rule) makes the whole group unavailable for a moment, e.g. while the chosen value is being
 * saved: the radios stay focusable and keep their checked state, but a click or an arrow key no longer changes the
 * choice, and an arrow key no longer moves focus either (a Space on the radio it landed on would pick it once the
 * group is back on). A native `disabled` would drop the focused radio out of the tab order and lose the user's
 * place. As with the hint's `aria-describedby`, the caller binds `aria-disabled="true"` on each input while `off`
 * holds, and `aria-busy` on the group when `off` means "saving".
 *
 * ```html
 * <fieldset tc-segmented [legend]="t('task.kind')">
 *   <label tc-segment><input type="radio" name="kind" value="feature" checked /> Feature</label>
 *   <label tc-segment><input type="radio" name="kind" value="bug" /> Bug</label>
 *   <p tc-segmented-hint id="kind-hint">Something new, or a change to what is there.</p>
 * </fieldset>
 * ```
 */
@Component({
  selector: 'fieldset[tc-segmented]',
  template: `
    <legend class="tc-segmented__legend">{{ legend() }}</legend>
    <div class="tc-segmented__options"><ng-content select="[tc-segment]" /></div>
    <ng-content select="[tc-segmented-hint]" />
  `,
  styleUrl: './segmented.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-segmented',
    '[class.tc-segmented--stack-phone]': 'stackOnPhone()',
    '[class.tc-segmented--wrap]': 'wrap()',
    '[class.tc-segmented--off]': 'off()',
    '(click)': 'onClick($event)',
    '(keydown)': 'onKeydown($event)',
  },
})
export class SegmentedRadio {
  readonly legend = input.required<string>();
  /**
   * On the phone the segments stack into one column (#688: three preset names do not fit side by side at 375 px,
   * and a truncated name is not an answer). Same radio group, same keys; only the layout changes.
   */
  readonly stackOnPhone = input(false, { transform: booleanAttribute });
  /**
   * Beyond the phone, a long list of values (one per language) breaks into rows of equal cells instead of squeezing
   * every name into one line, where the longest would be cut.
   */
  readonly wrap = input(false, { transform: booleanAttribute });
  /** Unavailable for now but still focusable; see the class doc. */
  readonly off = input(false, { transform: booleanAttribute });

  /** A cancelled click undoes the radio's check before `change` fires, so no value accessor ever sees it. */
  protected onClick(event: MouseEvent): void {
    if (this.off() && event.target instanceof HTMLInputElement && event.target.type === 'radio') {
      event.preventDefault();
    }
  }

  /** Arrow keys are the radio group's own navigation; while off, focus and choice both stay where they are. */
  protected onKeydown(event: KeyboardEvent): void {
    if (
      this.off() &&
      ARROW_KEYS.has(event.key) &&
      event.target instanceof HTMLInputElement &&
      event.target.type === 'radio'
    ) {
      event.preventDefault();
    }
  }
}

const ARROW_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** One segment: a native radio, visually hidden but focusable, and its words; the whole segment is the tap target. */
@Component({
  selector: 'label[tc-segment]',
  template: `<ng-content select="input" /><span class="tc-segment__text"><ng-content /></span>`,
  styleUrl: './segment.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-segment' },
})
export class Segment {}
