import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TeamGraphLoad } from '@console/entities/team-graph';
import { TeamGlyph, type TeamGlyphName } from '@console/shared/ui';

/** One full turn of the load ring, in the ring's own units (r = 21 in a 48-unit box). */
const RING_LENGTH = 2 * Math.PI * 21;

/** A stage's glyph in its family hue, inside the load ring: running work against `max_parallel`. Decorative. */
@Component({
  selector: 'tc-team-graph-glyph',
  imports: [TeamGlyph],
  template: `
    <svg class="tg-glyph__ring" viewBox="0 0 48 48" focusable="false">
      <circle class="tg-glyph__track" cx="24" cy="24" r="21" />
      @if (load() !== null) {
        <circle
          class="tg-glyph__value"
          cx="24"
          cy="24"
          r="21"
          [attr.stroke-dasharray]="ringLength"
          [attr.stroke-dashoffset]="offset()"
        />
      }
    </svg>
    <tc-team-glyph [name]="name()" size="lg" />
  `,
  styleUrl: './team-graph-glyph.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', '[class.tg-glyph--off]': 'isOff()' },
})
export class TeamGraphGlyph {
  readonly name = input.required<TeamGlyphName>();
  readonly load = input<TeamGraphLoad | null>(null);
  readonly isOff = input(false);

  protected readonly ringLength = RING_LENGTH;
  protected readonly offset = computed(() => {
    const load = this.load();
    return load === null || load.capacity === 0
      ? RING_LENGTH
      : RING_LENGTH * (1 - Math.min(1, load.running / load.capacity));
  });
}
