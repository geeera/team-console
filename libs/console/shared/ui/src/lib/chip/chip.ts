import { booleanAttribute, ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Icon, type IconName } from '../icon/icon';

export type ChipTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'demo';

/**
 * A status pill: one short word, an optional dot. Colour never carries the meaning alone — the text does. A caller
 * with no room to spare (the phone top bar's environment mark at 390 px, #470 item 1) sets the `--chip-px`/`--chip-fs`
 * custom properties on an ancestor instead of a size input — see `chip.css` — since they cross the component
 * boundary a tag or class selector cannot, with no `::ng-deep`.
 *
 * `icon` puts a decorative glyph before the word instead of the dot: a warning chip says it is one by its shape too,
 * since the warning tone is ink on the sunken fill (ADR 0017) and would otherwise read as a neutral chip (#1649).
 *
 * `demo` (#1145 S8) is a slip of paper with a hairline: the board's demo date, the one chip that names a day rather
 * than a state, so it reads as a calendar leaf beside the state chips.
 */
@Component({
  selector: 'tc-chip',
  imports: [Icon],
  template: `
    @if (icon(); as icon) {
      <tc-icon size="sm" [name]="icon" />
    } @else if (dot()) {
      <i class="tc-chip__dot" aria-hidden="true"></i>
    }
    <ng-content />
  `,
  styleUrl: './chip.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-chip',
    '[class.tc-chip--accent]': 'tone() === "accent"',
    '[class.tc-chip--success]': 'tone() === "success"',
    '[class.tc-chip--warning]': 'tone() === "warning"',
    '[class.tc-chip--danger]': 'tone() === "danger"',
    '[class.tc-chip--demo]': 'tone() === "demo"',
  },
})
export class Chip {
  readonly tone = input<ChipTone>('neutral');
  readonly dot = input(false, { transform: booleanAttribute });
  readonly icon = input<IconName | null>(null);
}
