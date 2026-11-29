import { CdkTrapFocus } from '@angular/cdk/a11y';
import { DIALOG_DATA } from '@angular/cdk/dialog';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, IconButton } from '../button/button';
import { Icon } from '../icon/icon';
import { SheetFooter } from '../sheet/sheet-footer';
import { calendarKeyAction } from './calendar-keys';
import { calendarNamesOf, type CalendarNames } from './calendar-names';
import {
  addMonths,
  isMonthOutOfBounds,
  isOutOfBounds,
  isSameMonth,
  monthGridOf,
  type DayBounds,
} from './date-math';

/** What the field hands the calendar it opens; `close` ends it — with a day to commit, or `null` to change nothing. */
export interface DatePickerPanelData {
  readonly presentation: 'popover' | 'sheet';
  readonly selected: string | null;
  /** The day focus starts on: the selected one, else today, else the first available day. */
  readonly start: string;
  readonly today: string;
  readonly bounds: DayBounds;
  readonly isDateDisabled: (day: string) => boolean;
  /** Decoration only (#346): a circled day and a hatched run, each with the words a screen reader adds. */
  readonly markedDay: string | null;
  readonly markedLabel: string;
  readonly hatchedRange: DayBounds | null;
  readonly hatchedLabel: string;
  readonly lang: string;
  readonly close: (day: string | null) => void;
}

interface DayCell {
  readonly day: string;
  readonly date: number;
  readonly label: string;
  readonly isToday: boolean;
  readonly isUnavailable: boolean;
  readonly isMarked: boolean;
  readonly isHatched: boolean;
}

let nextPanelId = 0;

/**
 * The calendar behind `DatePicker` (#307): month heading with prev/next, a Monday-first grid with a roving tab stop
 * and the APG date-picker keys, and «Сегодня» / «Готово». A popover on the Mac (its own `role="dialog"`, focus
 * trapped here) or the body of a `Sheet` on the phone (the sheet is the dialog, the actions go to its footer).
 * Picking a day only selects it; Enter on a day or «Готово» commits, everything else closes without a change.
 */
@Component({
  selector: 'tc-date-picker-panel',
  imports: [Button, CdkTrapFocus, Icon, IconButton, NgTemplateOutlet, SheetFooter, TranslocoPipe],
  templateUrl: './date-picker-panel.html',
  styleUrls: ['./date-picker-panel.css', './date-picker-panel-motion.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-date-panel',
    '[class.tc-date-panel--sheet]': 'isSheet',
    '[class.tc-date-panel--closing]': 'isClosing()',
    '[attr.role]': 'isSheet ? null : "dialog"',
    '[attr.aria-modal]': 'isSheet ? null : "true"',
    '[attr.aria-labelledby]': 'isSheet ? null : headingId',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class DatePickerPanel {
  protected readonly data = inject<DatePickerPanelData>(DIALOG_DATA);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly isSheet = this.data.presentation === 'sheet';
  protected readonly headingId = `tc-date-panel-${nextPanelId++}-month`;
  protected readonly names: CalendarNames = calendarNamesOf(this.data.lang, {
    todayMark: inject(TranslocoService).translate('ui.datePicker.todayMark'),
    unavailable: inject(TranslocoService).translate('ui.datePicker.unavailable'),
  });

  /** The day that is (or would be) committed. */
  protected readonly selected = signal<string | null>(this.data.selected);
  /** The grid's one tab stop; its month is the month on screen. */
  protected readonly focused = signal(this.data.start);
  /** Set by the field while the popover plays its exit. */
  readonly isClosing = signal(false);

  protected readonly monthLabel = computed(() => this.names.month(this.focused()));
  protected readonly weeks = computed(() =>
    monthGridOf(this.focused()).map((week) => week.map((day) => (day === null ? null : this.cellOf(day)))),
  );
  protected readonly isPrevOff = computed(() =>
    isMonthOutOfBounds(addMonths(this.focused(), -1), this.data.bounds),
  );
  protected readonly isNextOff = computed(() =>
    isMonthOutOfBounds(addMonths(this.focused(), 1), this.data.bounds),
  );
  protected readonly isTodayOff = computed(() => this.isUnavailable(this.data.today));

  constructor() {
    if (!this.isSheet) {
      // The sheet focuses the start day itself (`autoFocus`); the popover does it once it is on screen.
      this.focusCell();
    }
  }

  protected isUnavailable(day: string): boolean {
    return isOutOfBounds(day, this.data.bounds) || this.data.isDateDisabled(day);
  }

  protected showMonth(step: -1 | 1): void {
    const target = addMonths(this.focused(), step);
    // Keep the tab stop on an in-range day of the new month, so Tab into the grid lands somewhere sensible.
    this.moveTo(isOutOfBounds(target, this.data.bounds) ? this.firstInRangeOf(target) : target);
  }

  protected pick(cell: DayCell): void {
    this.moveTo(cell.day);
    if (!cell.isUnavailable) {
      this.selected.set(cell.day);
    }
  }

  protected onGridKeydown(event: KeyboardEvent): void {
    const action = calendarKeyAction(event, this.focused(), this.data.bounds);
    if (action === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === 'move') {
      this.moveTo(action.day);
      this.focusCell();
      return;
    }
    const day = this.focused();
    if (this.isUnavailable(day)) {
      return;
    }
    this.selected.set(day);
    if (action.close) {
      this.data.close(day);
    }
  }

  protected selectToday(): void {
    if (this.isTodayOff()) {
      return;
    }
    this.selected.set(this.data.today);
    this.moveTo(this.data.today);
  }

  protected done(): void {
    this.data.close(this.selected());
  }

  protected onEscape(event: Event): void {
    // In a sheet the CDK dialog owns Escape; the popover closes itself and keeps it from the dialog underneath.
    if (!this.isSheet) {
      event.preventDefault();
      event.stopPropagation();
      this.data.close(null);
    }
  }

  private moveTo(day: string): void {
    const isNewMonth = !isSameMonth(day, this.focused());
    this.focused.set(day);
    if (isNewMonth) {
      this.fadeDays();
    }
  }

  /** A month change cross-fades the days over `--dur-base` (1 ms under reduced motion, so nothing moves). */
  private fadeDays(): void {
    const host = this.host.nativeElement;
    const days = host.querySelector('.tc-date-panel__days');
    if (!(days instanceof HTMLElement) || typeof days.animate !== 'function') {
      return;
    }
    const style = getComputedStyle(host);
    const duration = parseFloat(style.getPropertyValue('--dur-base'));
    days.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: Number.isFinite(duration) ? duration : 0,
      easing: style.getPropertyValue('--ease-standard').trim() || 'ease',
    });
  }

  private cellOf(day: string): DayCell {
    const isToday = day === this.data.today;
    const isUnavailable = this.isUnavailable(day);
    const isMarked = this.data.markedDay === day;
    const isHatched = this.data.hatchedRange !== null && !isOutOfBounds(day, this.data.hatchedRange);
    const label = [
      this.names.fullDay(day),
      isToday ? this.names.todayMark : '',
      isMarked ? this.data.markedLabel : '',
      isHatched ? this.data.hatchedLabel : '',
      isUnavailable ? this.names.unavailable : '',
    ]
      .filter((part) => part !== '')
      .join(', ');
    return { day, date: Number(day.slice(8, 10)), label, isToday, isUnavailable, isMarked, isHatched };
  }

  /** The first day of `day`'s month that is inside the bounds (the month has one: its button was on). */
  private firstInRangeOf(day: string): string {
    const { min, max } = this.data.bounds;
    if (min !== null && isSameMonth(day, min) && day < min) {
      return min;
    }
    if (max !== null && isSameMonth(day, max) && day > max) {
      return max;
    }
    return day;
  }

  private focusCell(): void {
    afterNextRender(
      () => {
        const cell = this.host.nativeElement.querySelector<HTMLElement>('.tc-date-panel__day[tabindex="0"]');
        cell?.focus();
      },
      { injector: this.injector },
    );
  }
}
