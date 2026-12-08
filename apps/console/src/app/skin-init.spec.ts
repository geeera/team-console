import { PERSISTED_STATE_KEY, PERSISTED_STATE_VERSION } from '@console/shared/persisted-state';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `public/skin-init.js` runs before the app (#1179) and cannot import the model, so this runs the real file against
 * the model's own key and version: a change to either one fails here instead of flashing «Пульт» on a device that chose Paper Desk.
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
    localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'classic' }),
    );
    run();
    expect(root.hasAttribute('data-skin')).toBe(false);
  });

  it.each([
    ['nothing stored', null],
    ['a stored «Пульт»', JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'pult' })],
    ['no skin yet', JSON.stringify({ version: PERSISTED_STATE_VERSION })],
    ['an unknown skin', JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'neon' })],
    ['another version', JSON.stringify({ version: PERSISTED_STATE_VERSION + 1, skin: 'classic' })],
    ['garbage', '{not json'],
  ])('keeps the default «Пульт» for %s', (_name, stored) => {
    if (stored !== null) {
      localStorage.setItem(PERSISTED_STATE_KEY, stored);
    }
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
