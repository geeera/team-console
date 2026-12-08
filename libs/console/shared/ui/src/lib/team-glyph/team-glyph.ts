import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { IconSize } from '../icon/icon';

/** A circle as a closed path, so every glyph is one `d` string and `Icon`'s stroke rules apply unchanged. */
const dot = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/** 24-unit stroke glyphs of the team graph's stages (#781), one per node. */
const GLYPHS = {
  you: `${dot(12, 8, 4)}M4 21c0-4.4 3.6-6.5 8-6.5s8 2.1 8 6.5`,
  pm: 'M4 5.5h16v10.5H10l-6 4.5zM8.5 10h7M8.5 13h4.5',
  queue: `M5 6.5h14M5 12h14M5 17.5h9${dot(18.5, 17.5, 1.2)}`,
  orchestrator: `${dot(6, 12, 2.2)}${dot(18, 6, 2.2)}${dot(18, 18, 2.2)}M8.1 11L15.9 7M8.1 13l7.8 4`,
  developers: 'M9 7L4 12l5 5M15 7l5 5-5 5M13.2 5.5L10.8 18.5',
  qa: `${dot(12, 12, 8.5)}M8.3 12.3l2.6 2.6 4.8-5.2`,
  review: `M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z${dot(12, 12, 3)}`,
  security: 'M12 3l7 3v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6zM9.2 12l2 2 3.6-3.8',
  merge: `${dot(6, 5, 2.2)}${dot(6, 19, 2.2)}${dot(18, 12, 2.2)}M6 7.2v9.6M6 7.2c0 3.6 3.4 4.8 9.8 4.8`,
} as const;

export type TeamGlyphName = keyof typeof GLYPHS;
export const TEAM_GLYPH_NAMES = Object.keys(GLYPHS) as readonly TeamGlyphName[];

/** The six role hue families (`--role-*`, tokens.css 11b): intake, plan, build, check, guard, ship. */
export type TeamFamily = 'intake' | 'plan' | 'build' | 'check' | 'guard' | 'ship';

/** Which family each stage belongs to: one hue per family across the graph and every screen that names a role. */
export const TEAM_GLYPH_FAMILY: Readonly<Record<TeamGlyphName, TeamFamily>> = {
  you: 'intake',
  pm: 'intake',
  queue: 'plan',
  orchestrator: 'plan',
  developers: 'build',
  qa: 'check',
  review: 'check',
  security: 'guard',
  merge: 'ship',
};

/** The family's hue as a CSS value, for a `[style.--role-hue]` binding a stylesheet then reads. */
export function roleHueOf(family: TeamFamily): string {
  return `var(--role-${family})`;
}

/**
 * The nine stage glyphs of the team graph (you, PM, queue, orchestrator, developers, QA, review, security, merge).
 * Drawn with `currentColor` like `Icon`, so a node sets the role hue by colouring its parent; `hued` colours it with
 * its own family's hue instead (#1183). Decorative unless given a `label`.
 */
@Component({
  selector: 'tc-team-glyph',
  template: `<svg viewBox="0 0 24 24" focusable="false"><path [attr.d]="path()" /></svg>`,
  // Same box, sizes and stroke as `Icon`: one set of rules for every glyph.
  styleUrl: '../icon/icon.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-icon',
    '[class.tc-icon--sm]': 'size() === "sm"',
    '[class.tc-icon--lg]': 'size() === "lg"',
    '[class.tc-icon--xl]': 'size() === "xl"',
    '[attr.role]': 'label() ? "img" : null',
    '[attr.aria-label]': 'label() || null',
    '[attr.aria-hidden]': 'label() ? null : "true"',
    '[style.color]': 'hued() ? hue() : null',
  },
})
export class TeamGlyph {
  readonly name = input.required<TeamGlyphName>();
  readonly size = input<IconSize>('md');
  readonly label = input<string>('');
  /** Draw in the stage's family hue rather than the surrounding text colour. */
  readonly hued = input(false, { transform: booleanAttribute });

  protected readonly path = computed(() => GLYPHS[this.name()]);
  protected readonly hue = computed(() => roleHueOf(TEAM_GLYPH_FAMILY[this.name()]));
}
