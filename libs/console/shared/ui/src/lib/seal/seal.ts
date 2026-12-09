import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Icon, IconName } from '../icon/icon';

export type SealTone = 'wax' | 'ink';
/** An ink seal's colour (#1252): the state it stamps. Wax seals ignore it. */
export type SealInk = 'success' | 'warning' | 'danger' | 'neutral';

/**
 * A mark pressed onto a row or a card. Two tones:
 * - `wax` (default, ADR 0002): a small round `--accent-soft` seal with an icon, the way a private letter is closed.
 *   The `label` is its name for assistive tech and its hover hint (the native `title`, since a row's clipping surface
 *   would cut a kit tooltip off).
 * - `ink` (#1181, «Пульт»): the word itself stamped in a double frame, uppercase and tilted («Одобрено», «Принято»).
 *   On a dark surface it glows in its colour; under reduced motion it appears without the press. `ink` picks that colour
 *   from the state tokens (success by default), so a refusal can be stamped as plainly as an approval.
 *
 * Colour never carries the meaning alone: the label is always there, visible or for assistive tech.
 *
 * ```html
 * <tc-seal icon="lock" label="Private" />
 * <tc-seal tone="ink" label="Одобрено" />
 * <tc-seal tone="ink" ink="danger" label="Отклонено" />
 * ```
 */
@Component({
  selector: 'tc-seal',
  imports: [Icon],
  template: `
    @if (icon(); as name) {
      <tc-icon [name]="name" size="sm" />
    }
    @if (tone() === 'ink') {
      <span class="tc-seal__word">{{ label() }}</span>
    } @else {
      <span class="tc-sr-only">{{ label() }}</span>
    }
  `,
  styleUrl: './seal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-seal',
    '[class.tc-seal--ink]': 'tone() === "ink"',
    '[attr.data-ink]': 'tone() === "ink" ? ink() : null',
    '[attr.title]': 'tone() === "wax" ? label() : null',
  },
})
export class Seal {
  /** The wax seal's glyph; an ink seal usually goes without one. */
  readonly icon = input<IconName | null>(null);
  /** What the seal says, in words: «Приватный», «Одобрено». */
  readonly label = input.required<string>();
  readonly tone = input<SealTone>('wax');
  readonly ink = input<SealInk>('success');
}
