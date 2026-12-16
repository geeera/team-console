import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Icon, IconName } from '../icon/icon';

export type CardStamp = 'positive' | 'negative' | 'neutral';

const STAMP_GLYPH: Record<CardStamp, IconName> = {
  positive: 'check',
  negative: 'x',
  neutral: 'minus',
};

/**
 * A paper card: kind and number on top, a serif title, body, then actions and meta in the foot.
 * `stamp` presses the ink stamp onto it — the signature moment when a decision is answered
 * (ADR 0002); under reduced motion it simply appears. `live` marks running work with an accent edge and glow under «Пульт» (base.css).
 *
 * ```html
 * <tc-card [stamp]="answered() ? 'positive' : null">
 *   <span tc-card-kind>Question</span>
 *   <span tc-card-number>#13</span>
 *   <h3 tc-card-title>Ship the design kit?</h3>
 *   <p>Body text…</p>
 *   <button tc-button tc-card-action variant="primary">Approve</button>
 *   <span tc-card-meta>2 h ago</span>
 * </tc-card>
 * ```
 */
@Component({
  selector: 'tc-card',
  imports: [Icon],
  templateUrl: './card.html',
  styleUrl: './card.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-card',
    '[class.tc-card--stamped]': 'stamp() !== null',
    '[class.tc-card--negative]': 'stamp() === "negative"',
    '[class.tc-card--neutral]': 'stamp() === "neutral"',
    '[class.tc-card--sealed]': 'isSealed()',
    '[class.tc-card--flush]': 'flush()',
    '[class.tc-card--live]': 'live()',
    '[class.tc-card--stamp-aside]': 'stampAside() && stamp() !== null',
  },
})
export class Card {
  readonly stamp = input<CardStamp | null>(null);
  /**
   * A big round seal in place of the stamp's glyph (#361: «В релиз · 16.10» on a release card), already translated;
   * only with a `stamp`. Decorative like the stamp: the answer's receipt carries the same fact as text.
   */
  readonly seal = input<string | null>(null);
  /** No margin indent; the phone layout and lists use this. */
  readonly flush = input(false, { transform: booleanAttribute });
  /**
   * Work on this card is running (#1181): the accent edge and a soft glow under «Пульт». Decoration only — the card must still say
   * so in words or with a `tc-live-dot`, since colour and glow never carry the meaning alone.
   */
  readonly live = input(false, { transform: booleanAttribute });

  /**
   * The stamp keeps a column of its own (#1423 S4b, UI audit V6): the text stops short of it instead of running under
   * it. For a card whose body is long enough to reach the stamp (project setup's result); a short receipt needs none.
   */
  readonly stampAside = input(false, { transform: booleanAttribute });

  protected readonly isSealed = computed(() => this.stamp() !== null && !!this.seal());

  protected readonly stampGlyph = computed<IconName | null>(() => {
    const stamp = this.stamp();
    return stamp === null ? null : STAMP_GLYPH[stamp];
  });
}
