import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blend, contrast } from '../testing';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

type Tokens = Record<string, string>;

const ROOT = ':root';
const DARK = "[data-theme='dark']";
const DARK_AUTO = ":root:not([data-theme='light'])";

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

function hex(tokens: Tokens, name: string): string {
  const value = resolve(tokens, `--${name}`);
  if (!/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`--${name} resolves to ${value}, not #rrggbb`);
  }
  return value;
}

const light = declared(ROOT);
const dark = { ...light, ...declared(DARK) };
const darkAuto = { ...light, ...declared(DARK_AUTO) };

const THEMES = [
  ['light', light],
  ['dark', dark],
  ['dark by prefers-color-scheme', darkAuto],
] as const;

/** `--hover` is 6 % of the ink over the ground; an sRGB blend is within a step of the browser's oklab mix. */
const hoverOver = (tokens: Tokens, ground: string): string =>
  blend(hex(tokens, 'text'), hex(tokens, ground), 0.06);

/** Every ground text stands on (design 1618 system.md §2: the page, the sunken fill, the hover fill, the mat, the soft fills). */
function textGrounds(tokens: Tokens): [string, string][] {
  return [
    ...['bg', 'surface', 'bg-sunken', 'surface-2', 'mat', 'accent-soft', 'danger-soft'].map(
      (name): [string, string] => [`--${name}`, hex(tokens, name)],
    ),
    ['the hover fill on --bg', hoverOver(tokens, 'bg')],
  ];
}

/** Where a control stands: the page, a card, the sunken fill, and the row it is in when that row is hovered. */
function controlGrounds(tokens: Tokens): [string, string][] {
  return [
    ...['bg', 'surface', 'bg-sunken', 'surface-2'].map((name): [string, string] => [
      `--${name}`,
      hex(tokens, name),
    ]),
    ['the hover fill on --bg', hoverOver(tokens, 'bg')],
  ];
}

const TEXTS = ['text', 'text-2', 'text-3', 'accent-text', 'success-text', 'warning-text', 'danger-text'];
const ROLES = ['intake', 'plan', 'build', 'check', 'guard', 'ship'];
const FILLS = [
  ['accent-text', 'accent-soft'],
  ['success-text', 'success-soft'],
  ['warning-text', 'warning-soft'],
  ['danger-text', 'danger-soft'],
] as const;

// The contrast table of «Разбор» (design 1618 system.md §2, ADR 0017).
describe.each(THEMES)('«Разбор» — contrast in %s', (_theme, tokens) => {
  it.each(TEXTS.flatMap((text) => textGrounds(tokens).map(([on, ground]) => [text, on, ground] as const)))(
    '--%s reads at 4.5:1 on %s',
    (text, _on, ground) => {
      expect(contrast(hex(tokens, text), ground)).toBeGreaterThanOrEqual(4.5);
    },
  );

  // system.md: «the lowest text pair is 4.95:1». Pinned with a little room, so a drift shows before it reaches 4.5.
  it('keeps the weakest text pair at 4.9:1 or better', () => {
    const ratios = TEXTS.flatMap((text) =>
      textGrounds(tokens).map(([, ground]) => contrast(hex(tokens, text), ground)),
    );
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.9);
  });

  it.each(FILLS)('--%s reads at 4.5:1 on its soft fill --%s', (text, fill) => {
    expect(contrast(hex(tokens, text), hex(tokens, fill))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['accent-contrast', 'accent'],
    ['action-contrast', 'action'],
    ['danger-contrast', 'danger'],
  ])('--%s reads at 4.5:1 on --%s', (text, on) => {
    expect(contrast(hex(tokens, text), hex(tokens, on))).toBeGreaterThanOrEqual(4.5);
  });

  // WCAG 1.4.11: an unfilled control's edge and the focus ring hold 3:1 wherever the control stands.
  it.each(
    ['border-strong', 'control-edge', 'focus'].flatMap((edge) =>
      controlGrounds(tokens).map(([on, ground]) => [edge, on, ground] as const),
    ),
  )('--%s holds 3:1 on %s', (edge, _on, ground) => {
    expect(contrast(hex(tokens, edge), ground)).toBeGreaterThanOrEqual(3);
  });

  // #1649: the calm focus edge of a text input is the accent, and an invalid one's is red; each holds 3:1 against
  // whatever surrounds the field.
  it('the focused input’s edge is the accent', () => {
    expect(hex(tokens, 'field-focus-edge')).toBe(hex(tokens, 'accent'));
  });

  it.each(
    ['field-focus-edge', 'danger-text'].flatMap((edge) =>
      controlGrounds(tokens).map(([on, ground]) => [edge, on, ground] as const),
    ),
  )('a focused input’s edge in --%s holds 3:1 on %s', (edge, _on, ground) => {
    expect(contrast(hex(tokens, edge), ground)).toBeGreaterThanOrEqual(3);
  });

  it('success and warning have no hue: ink on the sunken fill', () => {
    for (const state of ['success', 'warning']) {
      expect(hex(tokens, `${state}-text`)).toBe(hex(tokens, 'text'));
      expect(hex(tokens, `${state}-soft`)).toBe(hex(tokens, 'bg-sunken'));
    }
  });

  it('a card is not a second background: --surface is --bg', () => {
    expect(hex(tokens, 'surface')).toBe(hex(tokens, 'bg'));
  });
});

// The Monitor (#1180) is ink in every theme: `tc-night` text over its ground and its surface.
describe('Monitor — contrast on the ink screen', () => {
  it.each(['night-bg', 'night-surface'])('a focused input’s edge holds 3:1 on --%s (#1649)', (on) => {
    const night: Tokens = { ...light, ...declared('.tc-night') };
    expect(contrast(hex(night, 'field-focus-edge'), hex(night, on))).toBeGreaterThanOrEqual(3);
  });

  const MONITOR_TEXTS = ['night-text', 'night-text-2', ...ROLES.map((role) => `night-${role}`)];
  it.each(MONITOR_TEXTS.flatMap((text) => ['night-bg', 'night-surface'].map((on) => [text, on] as const)))(
    '--%s reads at 4.5:1 on --%s',
    (text, on) => {
      expect(contrast(hex(light, text), hex(light, on))).toBeGreaterThanOrEqual(4.5);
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

const PAGES = [
  ['light', light],
  ['dark', dark],
] as const;

// #1265: the axe gate takes the colour field off for its scan (support/axe.ts), so this is the only check of text
// drawn over it. A mix of hues is never lighter than the lightest one, so each hue alone covers the worst case.
describe.each(PAGES)('Monitor colour field inside the %s theme', (_page, page) => {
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

// `tc-night` (11c) is the ink canvas in every theme: whatever the page around it is, a control inside reads the ink
// pairs. #1221: the primary button kept the light theme's white text on --night-build (1.8:1).
describe.each(PAGES)('tc-night inside the %s theme', (_page, page) => {
  const night: Tokens = { ...page, ...declared('.tc-night') };

  it.each(FILLS)('--%s reads at 4.5:1 on its soft fill --%s', (text, fill) => {
    expect(contrast(hex(night, text), hex(night, fill))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['accent-contrast', 'accent'],
    ['action-contrast', 'action'],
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

  it.each(['surface', 'surface-2'])('--control-edge holds 3:1 on --%s', (on) => {
    expect(contrast(hex(night, 'control-edge'), hex(night, on))).toBeGreaterThanOrEqual(3);
  });
});

// #1145 T5: a chosen tab, segment, lane or open picker is the page colour on a sunken track.
describe.each(THEMES)('Selection in %s', (_theme, tokens) => {
  it('is a chip of the page colour: --selected-bg is --surface', () => {
    expect(hex(tokens, 'selected-bg')).toBe(hex(tokens, 'surface'));
  });

  it('--text reads at 4.5:1 on the chosen chip', () => {
    expect(contrast(hex(tokens, 'text'), hex(tokens, 'selected-bg'))).toBeGreaterThanOrEqual(4.5);
  });

  it('--text-2 reads at 4.5:1 on the track (--bg-sunken)', () => {
    expect(contrast(hex(tokens, 'text-2'), hex(tokens, 'bg-sunken'))).toBeGreaterThanOrEqual(4.5);
  });

  it('--selected-border holds 3:1 on the track', () => {
    expect(contrast(hex(tokens, 'selected-border'), hex(tokens, 'bg-sunken'))).toBeGreaterThanOrEqual(3);
  });
});

describe('one look — structure', () => {
  // The values of design 1618 system.md §2, so a change of the palette is a change of the design first.
  const SYSTEM: Record<string, readonly [string, string]> = {
    '--bg': ['#ffffff', '#161819'],
    '--surface': ['#ffffff', '#161819'],
    '--bg-sunken': ['#eff1f1', '#25292b'],
    '--surface-2': ['#eff1f1', '#25292b'],
    '--mat': ['#eceeee', '#0e0f10'],
    '--text': ['#14181a', '#eceeed'],
    '--text-2': ['#454d51', '#bcc2c5'],
    '--text-3': ['#5f676b', '#9aa1a5'],
    '--border': ['#e2e5e6', '#2c3032'],
    '--border-strong': ['#848b8f', '#747c80'],
    '--control-edge': ['#848b8f', '#747c80'],
    '--accent': ['#08686f', '#7cc8cd'],
    '--accent-text': ['#08686f', '#7cc8cd'],
    '--focus': ['#08686f', '#7cc8cd'],
    '--accent-soft': ['#e3f0f1', '#1b3234'],
    '--danger': ['#b3261e', '#f2938a'],
    '--danger-text': ['#b3261e', '#f2938a'],
    '--danger-soft': ['#fbeae8', '#3a2220'],
    '--action': ['#14181a', '#eceeed'],
    '--action-contrast': ['#ffffff', '#14181a'],
  };

  it.each(Object.entries(SYSTEM))('%s has the values of system.md', (name, [day, night]) => {
    expect([light[name], dark[name], darkAuto[name]]).toEqual([day, night, night]);
  });

  it('declares the two dark selectors identically', () => {
    expect(declared(DARK_AUTO)).toEqual(
      Object.fromEntries(Object.keys(declared(DARK_AUTO)).map((name) => [name, declared(DARK)[name]])),
    );
    expect(Object.keys(declared(DARK)).sort()).toEqual(Object.keys(declared(DARK_AUTO)).sort());
  });

  it('draws a focused input’s edge thinner than the focus ring (#1649)', () => {
    const px = (name: string): number => Number(/^([\d.]+)px$/.exec(resolve(light, name))?.[1]);
    expect(px('--field-focus-w')).toBeGreaterThan(px('--border-w'));
    expect(px('--field-focus-w')).toBeLessThan(px('--focus-w'));
  });

  it('has one look: no skin and no scheme forcing', () => {
    expect(CSS).not.toContain('data-skin');
    expect(CSS).not.toContain('data-scheme');
  });

  it('has three levels of elevation: no third shadow and no glow', () => {
    const names = ALL_RULES.flatMap((rule) => Object.keys(rule.tokens));
    expect(names.filter((name) => /^--(shadow-3|ink-glow|owner-)/.test(name))).toEqual([]);
  });

  it('keeps of the old skin only the ink canvas’s own fills', () => {
    const names = new Set(ALL_RULES.flatMap((rule) => Object.keys(rule.tokens)));
    expect([...names].filter((name) => name.startsWith('--pult-')).sort()).toEqual([
      '--pult-night-accent-contrast',
      '--pult-night-danger',
      '--pult-night-danger-contrast',
    ]);
  });
});
