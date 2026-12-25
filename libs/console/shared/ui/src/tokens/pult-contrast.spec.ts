import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blend, contrast } from '../testing';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

type Tokens = Record<string, string>;

const ROOT = ':root';
const PULT_DAY = "[data-skin='pult']";
const PULT_NIGHT = ["[data-theme='dark'][data-skin='pult']", "[data-theme='dark'] [data-skin='pult']"];
const PULT_NIGHT_AUTO = [
  ":root:not([data-theme='light'])[data-skin='pult']",
  ":root:not([data-theme='light']) [data-skin='pult']",
];
const PAPER_DARK = "[data-theme='dark']";

interface Rule {
  selectors: string[];
  tokens: Tokens;
}

function rules(): Rule[] {
  const out: Rule[] = [];
  for (const [, selector = '', body = ''] of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const tokens: Tokens = {};
    for (const [, name = '', value = ''] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      tokens[name] = value.trim();
    }
    out.push({ selectors: selector.split(',').map((part) => part.trim()), tokens });
  }
  return out;
}

const ALL_RULES = rules();

/** Declarations of every rule whose selector list contains `selector`, merged in source order. */
function declared(selector: string): Tokens {
  return Object.assign(
    {},
    ...ALL_RULES.filter((rule) => rule.selectors.includes(selector)).map((r) => r.tokens),
  );
}

/** Follows `var(--x)` chains until a literal is left. */
function resolve(tokens: Tokens, name: string, seen = new Set<string>()): string {
  const raw = tokens[name];
  if (raw === undefined || seen.has(name)) {
    throw new Error(`${name} is not declared (or is circular)`);
  }
  const ref = /^var\((--[\w-]+)\)$/.exec(raw);
  return ref?.[1] ? resolve(tokens, ref[1], new Set(seen).add(name)) : raw;
}

const root = declared(ROOT);

/** The tokens an element carrying data-skin="pult" computes under a scheme (cascade by source order). */
function skinTokens(scheme: 'day' | 'night' | 'night-auto'): Tokens {
  const layers = {
    day: [declared(PULT_DAY)],
    night: [declared(PULT_DAY), ...PULT_NIGHT.map(declared)],
    'night-auto': [declared(PULT_DAY), ...PULT_NIGHT_AUTO.map(declared)],
  }[scheme];
  const merged: Tokens = { ...root };
  Object.assign(merged, ...layers);
  return merged;
}

function hex(tokens: Tokens, name: string): string {
  const value = resolve(tokens, `--${name}`);
  if (!/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`--${name} resolves to ${value}, not #rrggbb`);
  }
  return value;
}

const SCHEMES = [
  ['day', skinTokens('day')],
  ['night', skinTokens('night')],
  ['night by prefers-color-scheme', skinTokens('night-auto')],
] as const;

const TEXTS = ['text', 'text-2', 'text-3', 'accent-text', 'success-text', 'warning-text', 'danger-text'];
const GROUNDS = ['surface', 'surface-2', 'bg', 'bg-sunken'];
const ROLES = ['intake', 'plan', 'build', 'check', 'guard', 'ship'];
const FILLS = [
  ['accent-text', 'accent-soft'],
  ['success-text', 'success-soft'],
  ['warning-text', 'warning-soft'],
  ['danger-text', 'danger-soft'],
] as const;

// The contrast table of #1160 (owner approval 2026-12-03).
describe.each(SCHEMES)('«Пульт» skin — contrast in %s', (_scheme, tokens) => {
  it.each(TEXTS.flatMap((text) => GROUNDS.map((on) => [text, on] as const)))(
    '--%s reads at 4.5:1 on --%s',
    (text, on) => {
      expect(contrast(hex(tokens, text), hex(tokens, on))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(ROLES.flatMap((role) => GROUNDS.map((on) => [role, on] as const)))(
    '--role-%s reads at 4.5:1 on --%s',
    (role, on) => {
      expect(contrast(hex(tokens, `role-${role}`), hex(tokens, on))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(FILLS)('--%s reads at 4.5:1 on its soft fill --%s', (text, fill) => {
    expect(contrast(hex(tokens, text), hex(tokens, fill))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['accent-contrast', 'accent'],
    ['danger-contrast', 'danger'],
  ])('--%s reads at 4.5:1 on --%s', (text, on) => {
    expect(contrast(hex(tokens, text), hex(tokens, on))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(
    ['border-strong', 'control-edge', 'focus'].flatMap((edge) =>
      ['surface', 'bg'].map((on) => [edge, on] as const),
    ),
  )('--%s holds 3:1 on --%s', (edge, on) => {
    expect(contrast(hex(tokens, edge), hex(tokens, on))).toBeGreaterThanOrEqual(3);
  });

  it('a focused input’s edge differs from the resting one by 3:1 (#1642)', () => {
    expect(contrast(hex(tokens, 'text'), hex(tokens, 'control-edge'))).toBeGreaterThanOrEqual(3);
  });
});

// The Monitor (#1180) is ink in every skin: `tc-night` text over its ground and its surface.
describe('Monitor — contrast on the ink screen', () => {
  it('a focused input’s edge differs from the resting one by 3:1 (#1642)', () => {
    expect(contrast(hex(root, 'night-text'), hex(root, 'night-border-strong'))).toBeGreaterThanOrEqual(3);
  });

  const MONITOR_TEXTS = ['night-text', 'night-text-2', ...ROLES.map((role) => `night-${role}`)];
  it.each(MONITOR_TEXTS.flatMap((text) => ['night-bg', 'night-surface'].map((on) => [text, on] as const)))(
    '--%s reads at 4.5:1 on --%s',
    (text, on) => {
      expect(contrast(hex(root, text), hex(root, on))).toBeGreaterThanOrEqual(4.5);
    },
  );
});

/** The Monitor's colour field (`monitor.css` `:host::before`): its hues and the opacity they are painted at. */
function colourField(): { hues: string[]; opacity: number } {
  const css = readFileSync(join(HERE, '../lib/monitor/monitor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const body = /:host::before\s*\{([^{}]*)\}/.exec(css)?.[1] ?? '';
  const background = /\bbackground:([^;]+);/.exec(body)?.[1] ?? '';
  const hues = [...background.matchAll(/var\(--([\w-]+)\)/g)].map(([, name = '']) => name);
  const opacity = Number(/\bopacity:\s*([\d.]+);/.exec(body)?.[1]);
  // A hue written as a literal would slip past the pairs below, so every gradient has to name a token.
  if (hues.length === 0 || hues.length !== background.split('radial-gradient(').length - 1) {
    throw new Error('monitor.css: expected one token hue per gradient of the colour field');
  }
  if (Number.isNaN(opacity)) {
    throw new Error('monitor.css: the colour field has no numeric opacity');
  }
  return { hues, opacity };
}

// #1265: the axe gate takes the colour field off for its scan (support/axe.ts), so this is the only check of text
// drawn over it. A mix of hues is never lighter than the lightest one, so each hue alone covers the worst case.
describe.each([
  ['Paper Desk light', root],
  ['Paper Desk dark', { ...root, ...declared(PAPER_DARK) }],
  ['«Пульт» day', skinTokens('day')],
  ['«Пульт» night', skinTokens('night')],
] as const)('Monitor colour field inside %s', (_page, page) => {
  const night: Tokens = { ...page, ...declared('.tc-night') };
  const { hues, opacity } = colourField();

  it.each(
    [...TEXTS, ...ROLES.map((role) => `role-${role}`)].flatMap((text) =>
      hues.flatMap((hue) => ['night-bg', 'night-surface'].map((on) => [text, hue, on] as const)),
    ),
  )('--%s reads at 4.5:1 on --%s over --%s', (text, hue, on) => {
    const ground = blend(hex(night, hue), hex(night, on), opacity);
    expect(contrast(hex(night, text), ground)).toBeGreaterThanOrEqual(4.5);
  });

  // #1233: the pairs above only say "≥ 4.5"; this pins how much room the 0.14 field leaves, so raising the opacity or
  // brightening a hue shows as a drop here before it reaches the limit.
  it('keeps the worst text over the field at 5.5:1 or better', () => {
    const ratios = [...TEXTS, ...ROLES.map((role) => `role-${role}`)].flatMap((text) =>
      hues.flatMap((hue) =>
        ['night-bg', 'night-surface'].map((on) =>
          contrast(hex(night, text), blend(hex(night, hue), hex(night, on), opacity)),
        ),
      ),
    );
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(5.5);
  });
});

// `tc-night` (11c) is the ink canvas in every theme and skin: whatever the page around it is, a control inside reads
// the ink pairs. #1221: the primary button kept the light theme's white text on --night-build (1.8:1).
describe.each([
  ['Paper Desk light', root],
  ['Paper Desk dark', { ...root, ...declared(PAPER_DARK) }],
  ['«Пульт» day', skinTokens('day')],
  ['«Пульт» night', skinTokens('night')],
] as const)('tc-night inside %s', (_page, page) => {
  const night: Tokens = { ...page, ...declared('.tc-night') };

  it.each(FILLS)('--%s reads at 4.5:1 on its soft fill --%s', (text, fill) => {
    expect(contrast(hex(night, text), hex(night, fill))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['accent-contrast', 'accent'],
    ['danger-contrast', 'danger'],
  ])('--%s reads at 4.5:1 on --%s', (text, on) => {
    expect(contrast(hex(night, text), hex(night, on))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(
    ['text', 'text-2', 'accent-text', 'warning-text', 'danger-text'].flatMap((text) =>
      ['surface', 'surface-2'].map((on) => [text, on] as const),
    ),
  )('--%s reads at 4.5:1 on --%s', (text, on) => {
    expect(contrast(hex(night, text), hex(night, on))).toBeGreaterThanOrEqual(4.5);
  });
});

// #1145 T5 (owner, 2026-12-09): a chosen tab, segment, lane or open picker is raised paper on a sunken track, in every
// skin and scheme. The chosen word reads on the chip, the others on the track; under «Пульт», whose control edges hold
// 3:1, the chip's hairline holds it against the track too.
describe.each([
  ['Paper Desk light', root, false],
  ['Paper Desk dark', { ...root, ...declared(PAPER_DARK) }, false],
  ['«Пульт» day', skinTokens('day'), true],
  ['«Пульт» night', skinTokens('night'), true],
  ['«Пульт» night by prefers-color-scheme', skinTokens('night-auto'), true],
] as const)('Selection in %s', (_page, tokens, holdsEdges) => {
  it('is a paper chip: --selected-bg is --surface', () => {
    expect(hex(tokens, 'selected-bg')).toBe(hex(tokens, 'surface'));
  });

  it('--text reads at 4.5:1 on the chosen chip', () => {
    expect(contrast(hex(tokens, 'text'), hex(tokens, 'selected-bg'))).toBeGreaterThanOrEqual(4.5);
  });

  it('--text-2 reads at 4.5:1 on the track (--bg-sunken)', () => {
    expect(contrast(hex(tokens, 'text-2'), hex(tokens, 'bg-sunken'))).toBeGreaterThanOrEqual(4.5);
  });

  it.runIf(holdsEdges)('--selected-border holds 3:1 on the track', () => {
    expect(contrast(hex(tokens, 'selected-border'), hex(tokens, 'bg-sunken'))).toBeGreaterThanOrEqual(3);
  });
});

describe('«Пульт» skin — structure', () => {
  it('declares the two night selectors identically', () => {
    const [dark = {}, auto = {}] = [PULT_NIGHT, PULT_NIGHT_AUTO].map((selectors) =>
      declared(selectors[0] ?? ''),
    );
    expect(auto).toEqual(dark);
    for (const selectors of [PULT_NIGHT, PULT_NIGHT_AUTO]) {
      expect(declared(selectors[1] ?? '')).toEqual(declared(selectors[0] ?? ''));
    }
  });

  it('uses the day border-strong of #1176', () => {
    expect(hex(skinTokens('day'), 'border-strong')).toBe('#788596');
  });

  it('reuses the #1154 --night-* palette for night rather than copying it', () => {
    const night = skinTokens('night');
    expect(night['--bg']).toBe('var(--night-bg)');
    expect(night['--surface']).toBe('var(--night-surface)');
    expect(hex(night, 'role-guard')).toBe(hex(night, 'night-guard'));
  });

  it('declares the derived mixes again on the skin element', () => {
    const skin = declared(PULT_DAY);
    for (const name of [
      '--hover',
      '--hover-solid',
      '--pressed',
      '--accent-hover',
      '--danger-hover',
      '--skeleton',
      '--switch-locked-track',
    ]) {
      expect(skin[name]).toContain('color-mix(');
    }
  });

  it('has no data-scheme forcing in production tokens', () => {
    expect(CSS).not.toContain('data-scheme');
  });
});

// Paper Desk must resolve exactly as on dev when `data-skin` is absent: a sample of the 9 / 10 values, pinned.
describe('Paper Desk — untouched by the skin', () => {
  const PAPER_LIGHT: Tokens = {
    '--bg': '#f7f3ec',
    '--surface': '#fffdf9',
    '--text': '#29251f',
    '--border-strong': '#cfc5b5',
    '--accent': '#3e6a48',
    '--accent-text': '#2f5638',
    '--danger': '#9a3324',
    '--focus': '#3e6a48',
    '--hover': 'color-mix(in oklab, var(--text) 6%, transparent)',
    '--skeleton': 'color-mix(in oklab, var(--text) 8%, transparent)',
  };
  const PAPER_DARK_SAMPLE: Tokens = {
    '--bg': '#1c1a17',
    '--surface': '#25221e',
    '--text': '#eee8dd',
    '--border-strong': '#4a443b',
    '--accent': '#8fbc92',
    '--danger': '#f0a091',
    '--focus': '#a8d0aa',
  };

  it('keeps the light values on :root', () => {
    expect(Object.fromEntries(Object.keys(PAPER_LIGHT).map((name) => [name, root[name]]))).toEqual(
      PAPER_LIGHT,
    );
  });

  it('keeps the dark values under data-theme=dark and under the OS preference', () => {
    for (const selector of [PAPER_DARK, ":root:not([data-theme='light'])"]) {
      const dark = declared(selector);
      expect(Object.fromEntries(Object.keys(PAPER_DARK_SAMPLE).map((name) => [name, dark[name]]))).toEqual(
        PAPER_DARK_SAMPLE,
      );
    }
  });

  it('remaps semantic tokens only behind data-skin', () => {
    const semantic = /^--(bg|surface|text|border|accent|danger|focus|role|hover|pressed|skeleton)/;
    for (const rule of ALL_RULES) {
      const touchesSemantic = Object.keys(rule.tokens).some((name) => semantic.test(name));
      // Judged per selector: `.tc-night` shares its block with the skin-gated plain monitor (#1182).
      const isSkinOrPaper = rule.selectors.every(
        (selector) => selector.includes("[data-skin='pult']") || !selector.includes('data-skin'),
      );
      expect(isSkinOrPaper || !touchesSemantic).toBe(true);
    }
  });
});
