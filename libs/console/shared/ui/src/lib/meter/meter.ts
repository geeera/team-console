import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type MeterSize = 'md' | 'lg';
/** #1326: a ratio near its limit (`warning`) or at it (`danger`); `accent` is the plain progress fill. */
export type MeterTone = 'accent' | 'warning' | 'danger';

/**
 * A thin progress bar for a ratio the text next to it already states ("3 of 8 done"), so it is decorative:
 * `aria-hidden`, never the only carrier of the number. `max` 0 reads as empty, values outside 0…max are clamped.
 *
 * With `appear` the fill grows from the start edge when the meter is first shown (#359); a caller staggers a row of
 * meters by setting the `--i` custom property (its place in the row), multiplied in CSS by the #506 `--stagger`
 * token. Reduced motion shows the fill at once (`--stagger` is 0).
 *
 * ```html
 * <tc-meter [value]="shipped" [max]="planned" appear [style.--i]="rowIndex" />
 * ```
 */
@Component({
  selector: 'tc-meter',
  template: `<i
    class="tc-meter__fill"
    [class.tc-meter__fill--appear]="appear()"
    [style.inline-size.%]="percent()"
  ></i>`,
  styleUrl: './meter.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-meter',
    'aria-hidden': 'true',
    '[class.tc-meter--lg]': 'size() === "lg"',
    '[class.tc-meter--warning]': 'tone() === "warning"',
    '[class.tc-meter--danger]': 'tone() === "danger"',
  },
})
export class Meter {
  readonly value = input.required<number>();
  readonly max = input.required<number>();
  /** Fills from empty on first show instead of standing full-grown. */
  readonly appear = input(false, { transform: booleanAttribute });
  /** `lg` (#1324): the thick runway a hero figure stands on; `md` is the row meter. */
  readonly size = input<MeterSize>('md');
  /** The fill's colour; the text beside the meter still says the state in words. */
  readonly tone = input<MeterTone>('accent');

  protected readonly percent = computed(() => meterPercent(this.value(), this.max()));
}

/** `value / max` as a whole percentage in 0…100; 0 for an empty or invalid `max`. */
export function meterPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) {
    return 0;
  }
  return Math.round((Math.min(Math.max(value, 0), max) / max) * 100);
}
