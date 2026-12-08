import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(HERE, 'tokens.css'), 'utf8');

const NAMES = ['--bg', '--text', '--surface', '--role-intake', '--role-build'] as const;

function mount(
  rootTheme: 'light' | 'dark',
  childTheme: 'light' | 'dark',
): { root: HTMLElement; child: HTMLElement } {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const root = document.documentElement;
  root.dataset['theme'] = rootTheme;
  const child = document.createElement('div');
  child.dataset['theme'] = childTheme;
  document.body.append(child);
  return { root, child };
}

function read(el: Element): Record<string, string> {
  const computed = getComputedStyle(el);
  return Object.fromEntries(NAMES.map((name) => [name, computed.getPropertyValue(name).trim()]));
}

describe('kit tokens scoped to an element (#1167)', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    delete document.documentElement.dataset['theme'];
  });

  it('gives a dark-scoped child the dark values inside a light root', () => {
    const { root, child } = mount('light', 'dark');
    const light = read(root);
    const dark = read(child);
    expect(dark['--bg']).toBe('#1c1a17');
    expect(dark['--text']).toBe('#eee8dd');
    expect(dark['--surface']).toBe('#25221e');
    expect(dark['--role-intake']).toBe('#8fb0e0');
    expect(light['--bg']).toBe('#f7f3ec');
    expect(light['--role-intake']).toBe('#3a5a8c');
  });

  it('gives a light-scoped child the light values inside a dark root', () => {
    const { root, child } = mount('dark', 'light');
    expect(read(root)['--bg']).toBe('#1c1a17');
    const light = read(child);
    expect(light['--bg']).toBe('#f7f3ec');
    expect(light['--text']).toBe('#29251f');
    expect(light['--surface']).toBe('#fffdf9');
    expect(light['--role-build']).toBe('#3e6a48');
  });
});

describe('derived colour (#1167)', () => {
  it('is re-declared on every themed element so the mixes follow the scope', () => {
    const block = css
      .match(/\/\* 11 · derived[\s\S]*?\*\/\s*([^{]+)\{/)?.[1]
      ?.replace(/\s+/g, ' ')
      .trim();
    // `.tc-night` (#1221; the Monitor of #1180 among them) remaps --text/--surface/--accent on its own element; so
    // does a plain monitor under «Пульт» (#1182).
    expect(block).toBe(":root, [data-theme], .tc-night, [data-skin='pult'] .tc-monitor--plain");
  });
});
