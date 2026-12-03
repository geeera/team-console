import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESIGN_COMPONENTS, DESIGN_SPACE_TOKENS, DESIGN_TEXT_COLORS } from '@shared/contracts';

// The contract lists token names by hand (shared code reads no kit file); this keeps them in step with the kit.
const TOKENS_CSS = join(import.meta.dirname, '../../../libs/console/shared/ui/src/tokens/tokens.css');
const declared = new Set(
  [...readFileSync(TOKENS_CSS, 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
);

describe('tc-design/v1 token names', () => {
  it.each([...DESIGN_SPACE_TOKENS, ...DESIGN_TEXT_COLORS])('--%s is a kit token', (name) => {
    expect(declared.has(`--${name}`)).toBe(true);
  });

  it.each(Object.entries(DESIGN_COMPONENTS))('%s reads only kit tokens', (_, spec) => {
    expect(spec.tokens.filter((token) => !declared.has(token))).toEqual([]);
  });
});
