import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { IconSize } from '../icon/icon';

/** A circle as a closed path, so every glyph is one `d` string and `Icon`'s stroke rules apply unchanged. */
const dot = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/**
 * 24-unit stroke glyphs of the team graph's stages (#781), one per node, then one per helper role (#1259): the roles
 * of the graph's «Помогают» row, which work beside the flow rather than at a stage of it.
 */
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
  architect: 'M12 3l9.5 5L12 13 2.5 8zM2.5 12.5l9.5 5 9.5-5M2.5 17l9.5 5 9.5-5',
  'ux-designer': 'M3.5 3.5h8v6h-8zM12.5 14.5h8v6h-8zM7.5 9.5v8h5',
  'ui-designer': `M12 21.5L4.5 11.5 8.5 3h7l4 8.5zM12 12v9.5${dot(12, 9, 1.6)}`,
  devops:
    'M12 12c-2.2-3.3-3.8-4.5-6-4.5a4.5 4.5 0 000 9c2.2 0 3.8-1.2 6-4.5s3.8-4.5 6-4.5a4.5 4.5 0 010 9c-2.2 0-3.8-1.2-6-4.5z',
  analyst: 'M3.5 20.5h17M7 17v-5M12 17V5.5M17 17v-8.5',
  scribe: 'M6 3h8l4.5 4.5V21H6zM13.5 3v5h5M9.5 13h5M9.5 17h3',
} as const;

export type TeamGlyphName = keyof typeof GLYPHS;
export const TEAM_GLYPH_NAMES = Object.keys(GLYPHS) as readonly TeamGlyphName[];

/** The six role hue families (`--role-*`, tokens.css 11b): intake, plan, build, check, guard, ship. */
export type TeamFamily = 'intake' | 'plan' | 'build' | 'check' | 'guard' | 'ship';

/**
 * Which family each glyph belongs to: one hue per family across the graph and every screen that names a role. A helper
 * takes the family of the stage it works closest to (#1259): the architect and the UX designer shape the plan, the UI
 * designer builds the kit, the analyst feeds intake, devops and the scribe ship.
 */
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
  architect: 'plan',
  'ux-designer': 'plan',
  'ui-designer': 'build',
  devops: 'ship',
  analyst: 'intake',
  scribe: 'ship',
};

/** The family's hue as a CSS value, for a `[style.--role-hue]` binding a stylesheet then reads. */
export function roleHueOf(family: TeamFamily): string {
  return `var(--role-${family})`;
}

/**
 * The glyph's family hue as a CSS value (#1259): the one glyph→hue mapping every screen uses. `null` passes through,
 * so a row with no glyph binds no hue.
 */
export function glyphHueOf(name: TeamGlyphName): string;
export function glyphHueOf(name: TeamGlyphName | null): string | null;
export function glyphHueOf(name: TeamGlyphName | null): string | null {
  return name === null ? null : roleHueOf(TEAM_GLYPH_FAMILY[name]);
}

/**
 * The nine stage glyphs of the team graph (you, PM, queue, orchestrator, developers, QA, review, security, merge) and
 * the six helper-role glyphs (architect, UX and UI designers, devops, analyst, scribe).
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
  protected readonly hue = computed(() => glyphHueOf(this.name()));
}
