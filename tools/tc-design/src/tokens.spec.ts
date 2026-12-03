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

describe('DESIGN_TOKENS and tokens.css', () => {
  it('offers exactly the kit spacing scale', () => {
    const kit = declaredOf('space-').filter((name) => !SPACE_NOT_OFFERED.includes(name));
    expect([...DESIGN_TOKENS.space].sort()).toEqual(kit.sort());
  });

  it('offers exactly the kit radii', () => {
    expect([...DESIGN_TOKENS.radius].sort()).toEqual(declaredOf('r-').sort());
  });

  it.each(DESIGN_TOKENS.textColor)('--%s is a kit token', (name) => {
    expect(declared.has(`--${name}`)).toBe(true);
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
