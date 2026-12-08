import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESIGN_COMPONENTS, DESIGN_ICONS, DESIGN_TOKENS } from '@shared/contracts';

// The contract lists the kit's names by hand (shared code reads no kit file); these specs keep them in step.
const KIT = join(import.meta.dirname, '../../../libs/console/shared/ui/src');
const tokensCss = readFileSync(join(KIT, 'tokens/tokens.css'), 'utf8');
const declared = new Set([...tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/g)].flatMap((match) => match[1] ?? []));
const declaredOf = (prefix: string): string[] =>
  [...declared].filter((name) => name.startsWith(`--${prefix}`)).map((name) => name.slice(2));

// `--space-px` is a hairline for the kit's own borders, not a layout step.
const SPACE_NOT_OFFERED = ['space-px'];
// `--owner-text` is the chat bubble's own colour, not a text role. `--night-text` is the «Пульт» palette that `--text`
// already resolves to on the `night` surface (#1174, #1202); offered alone it would paint night text on a light page.
// `--receipt-text` is an answered item's receipt colour (#1182), a component's own like `--owner-text`.
const TEXT_COLOR_NOT_OFFERED = ['owner-text', 'night-text', 'receipt-text'];

describe('DESIGN_TOKENS and tokens.css', () => {
  it('offers exactly the kit spacing scale', () => {
    const kit = declaredOf('space-').filter((name) => !SPACE_NOT_OFFERED.includes(name));
    expect([...DESIGN_TOKENS.space].sort()).toEqual(kit.sort());
  });

  it('offers exactly the kit radii', () => {
    expect([...DESIGN_TOKENS.radius].sort()).toEqual(declaredOf('r-').sort());
  });

  it('offers exactly the kit text colours', () => {
    const kit = [...declared]
      .map((name) => name.slice(2))
      .filter((name) => /^text(-\d)?$|^[a-z]+-text$/.test(name) && !TEXT_COLOR_NOT_OFFERED.includes(name));
    expect([...DESIGN_TOKENS.textColor].sort()).toEqual(kit.sort());
  });

  it('backs every kit surface with a kit token', () => {
    // `night` is the «Пульт» class of #1154, not a single token; `none` draws nothing.
    const backing: Record<string, string | null> = {
      none: null,
      surface: '--surface',
      sunken: '--bg-sunken',
      night: null,
    };
    expect(Object.keys(backing).sort()).toEqual([...DESIGN_TOKENS.surface].sort());
    for (const token of Object.values(backing)) if (token !== null) expect(declared.has(token)).toBe(true);
  });

  it.each(Object.entries(DESIGN_COMPONENTS))('%s reads only kit tokens', (_, spec) => {
    expect(spec.tokens.filter((token) => !declared.has(token))).toEqual([]);
  });
});

describe('DESIGN_ICONS and the kit glyphs', () => {
  it('names exactly the glyphs of icon.ts', () => {
    const iconTs = readFileSync(join(KIT, 'lib/icon/icon.ts'), 'utf8');
    const block = /const GLYPHS = \{([\s\S]*?)\n\} as const/.exec(iconTs)?.[1] ?? '';
    const glyphs = [...block.matchAll(/^ {2}'?([a-z][a-z-]*)'?:/gm)].flatMap((match) => match[1] ?? []);
    expect(glyphs.length).toBeGreaterThan(0);
    expect([...DESIGN_ICONS].sort()).toEqual(glyphs.sort());
  });
});
