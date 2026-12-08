import {
  afterRenderEffect,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
} from '@angular/core';

/**
 * A few mutually exclusive values side by side (#107: Feature / Bug / Chore), drawn as inked segments over a native
 * radio group: the browser keeps the semantics — one Tab stop, arrow keys move the choice, the legend names the
 * group. An optional `[tc-segmented-hint]` line under the segments says what the chosen value means; point each
 * input's `aria-describedby` at it.
 *
 * `off` (after `Switch`'s rule) makes the whole group unavailable for a moment, e.g. while the chosen value is being
 * saved: every radio stays focusable and keeps its checked state, carries `aria-disabled="true"`, and a click or an
 * arrow key no longer changes the choice. A native `disabled` would drop the focused radio out of the tab order and
 * lose the user's place; set `aria-busy` on the group yourself when `off` means "saving".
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
}

/** One segment: a native radio, visually hidden but focusable, and its words; the whole segment is the tap target. */
@Component({
  selector: 'label[tc-segment]',
  template: `<ng-content select="input" /><span class="tc-segment__text"><ng-content /></span>`,
  styleUrl: './segment.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-segment' },
})
export class Segment {
  private readonly group = inject(SegmentedRadio, { optional: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // The radio is the caller's projected element, so its `aria-disabled` is set here rather than bound.
    afterRenderEffect(() => {
      const isOff = this.group?.off() ?? false;
      const radio = this.host.nativeElement.querySelector('input');
      if (isOff) {
        radio?.setAttribute('aria-disabled', 'true');
      } else {
        radio?.removeAttribute('aria-disabled');
      }
    });
  }
}
