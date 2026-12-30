import { OLD_STATE_KEY, SKIN_KEY } from '@console/shared/persisted-state';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `public/skin-init.js` runs before the app (#1179) and cannot import it, so this runs the real file against
 * `SkinStore`'s own keys: a change to either one fails here instead of flashing «Пульт» on a device that chose Paper Desk.
 */
const script = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'skin-init.js'), 'utf8');

function run(): void {
  // Indirect eval: a classic script's scope, as the browser runs it.
  (0, eval)(script);
}

describe('skin-init.js', () => {
  const root = document.documentElement;

  // index.html ships the default («Пульт», #1253) in the markup; the script runs against that.
  beforeEach(() => root.setAttribute('data-skin', 'pult'));

  afterEach(() => {
    root.removeAttribute('data-skin');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('takes «Пульт» off for a device that chose the classic look', () => {
    localStorage.setItem(SKIN_KEY, 'classic');
    run();
    expect(root.hasAttribute('data-skin')).toBe(false);
  });

  it('does so on the first start after an update too, while the look is still in the old state', () => {
    localStorage.setItem(OLD_STATE_KEY, JSON.stringify({ version: 1, skin: 'classic' }));
    run();
    expect(root.hasAttribute('data-skin')).toBe(false);
  });

  it.each<[string, Record<string, string>]>([
    ['nothing stored', {}],
    ['a stored «Пульт»', { [SKIN_KEY]: 'pult' }],
    ['an unknown look', { [SKIN_KEY]: 'neon' }],
    [
      'a stored «Пульт» over an old state',
      { [SKIN_KEY]: 'pult', [OLD_STATE_KEY]: JSON.stringify({ version: 1, skin: 'classic' }) },
    ],
    ['an old state with no look', { [OLD_STATE_KEY]: JSON.stringify({ version: 1 }) }],
    ['a garbled old state', { [OLD_STATE_KEY]: '{not json' }],
  ])('keeps the default «Пульт» for %s', (_name, stored) => {
    Object.entries(stored).forEach(([key, value]) => localStorage.setItem(key, value));
    run();
    expect(root.getAttribute('data-skin')).toBe('pult');
  });

  it('never throws when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(run).not.toThrow();
    expect(root.getAttribute('data-skin')).toBe('pult');
  });
});
