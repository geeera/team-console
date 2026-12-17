import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  isDevMode,
  signal,
} from '@angular/core';

/**
 * The most values a segmented control holds (#1423 V8): more do not fit side by side on a phone or read at a glance,
 * so a longer list (seven languages) is the kit's `Select`.
 */
export const SEGMENTED_MAX_OPTIONS = 4;

/**
 * A few mutually exclusive values side by side (#107: Feature / Bug / Chore), drawn as a sunken track with the chosen
 * value raised (#1145 T5) over a native radio group: the browser keeps the semantics — one Tab stop, arrow keys move the choice, the legend names the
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
 * A value is never cut (#1145 F-G7): each segment is at least as wide as its words, and when the words no longer fit
 * side by side the group stacks into one value per row. It measures itself, so a longer locale stacks by itself.
 *
 * At most `SEGMENTED_MAX_OPTIONS` (4) values (#1423 V8): a longer list is a `Select`. In dev mode (`nx serve`,
 * Storybook, unit tests) a group with more logs an error naming its legend.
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
    <legend class="tc-segmented__legend" [class.tc-sr-only]="legendHidden()">{{ legend() }}</legend>
    <div class="tc-segmented__options tc-track"><ng-content select="[tc-segment]" /></div>
    <ng-content select="[tc-segmented-hint]" />
  `,
  styleUrl: './segmented.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-segmented',
    '[class.tc-segmented--stack-phone]': 'stackOnPhone()',
    '[class.tc-segmented--off]': 'off()',
    '[class.tc-segmented--stacked]': 'stacked()',
    '(click)': 'onClick($event)',
    '(keydown)': 'onKeydown($event)',
  },
})
export class SegmentedRadio {
  readonly legend = input.required<string>();
  /**
   * The legend is read but not shown (#1423 O8): a view switch in a toolbar row, whose values already say what it
   * switches («Схема | Шаги»), keeps the group's name for assistive tech without a label line above it.
   */
  readonly legendHidden = input(false, { transform: booleanAttribute });
  /**
   * On the phone the segments stack into one column (#688: three preset names do not fit side by side at 375 px,
   * and a truncated name is not an answer). Same radio group, same keys; only the layout changes.
   */
  readonly stackOnPhone = input(false, { transform: booleanAttribute });
  /** Unavailable for now but still focusable; see the class doc. */
  readonly off = input(false, { transform: booleanAttribute });

  /** The segments' words do not fit side by side, so they stack (F-G7). */
  protected readonly stacked = signal(false);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const count = host.querySelectorAll('.tc-segment').length;
      if (isDevMode() && count > SEGMENTED_MAX_OPTIONS) {
        console.error(
          `SegmentedRadio «${this.legend()}» has ${count} values; more than ${SEGMENTED_MAX_OPTIONS} is a Select (#1423 V8).`,
        );
      }
      const options = host.querySelector<HTMLElement>('.tc-segmented__options');
      if (options === null || typeof ResizeObserver === 'undefined') {
        return;
      }
      const measure = (): void => this.stacked.set(!segmentsFit(options));
      // The words change with the locale and the values with the caller's @for, so the words are watched too.
      const sizes = new ResizeObserver(measure);
      const watch = (): void => {
        sizes.disconnect();
        sizes.observe(options);
        options.querySelectorAll('.tc-segment__text').forEach((text) => sizes.observe(text));
      };
      const children = new MutationObserver(watch);
      children.observe(options, { childList: true });
      watch();
      destroyRef.onDestroy(() => {
        children.disconnect();
        sizes.disconnect();
      });
    });
  }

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

/**
 * Whether every segment's words fit side by side in `options`: the sum of the words' own widths, the segments'
 * inline padding and the gaps, against the track's content box. Read from the words rather than the cells, so the
 * answer is the same whether the group is stacked at the moment or not.
 */
export function segmentsFit(options: HTMLElement): boolean {
  const track = getComputedStyle(options);
  const available =
    options.clientWidth - (parseFloat(track.paddingLeft) || 0) - (parseFloat(track.paddingRight) || 0);
  const segments = Array.from(options.querySelectorAll<HTMLElement>('.tc-segment'));
  const gaps = (parseFloat(track.columnGap) || 0) * Math.max(segments.length - 1, 0);
  const needed = segments.reduce((sum, segment) => {
    const cell = getComputedStyle(segment);
    const words = segment.querySelector('.tc-segment__text')?.getBoundingClientRect().width ?? 0;
    return sum + words + (parseFloat(cell.paddingLeft) || 0) + (parseFloat(cell.paddingRight) || 0);
  }, gaps);
  // Half a pixel of slack: layout widths are fractional.
  return needed <= available + 0.5;
}

const ARROW_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** One segment: a native radio, visually hidden but focusable, and its words; the whole segment is the tap target. */
@Component({
  selector: 'label[tc-segment]',
  template: `<ng-content select="input" /><span class="tc-segment__text"><ng-content /></span>`,
  styleUrl: './segment.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-segment tc-track__cell' },
})
export class Segment {}
