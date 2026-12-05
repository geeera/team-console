import { PERSISTED_STATE_KEY, PERSISTED_STATE_VERSION } from '@console/shared/persisted-state';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `public/skin-init.js` runs before the app (#1179) and cannot import the model, so this runs the real file against
 * the model's own key and version: a change to either one fails here instead of flashing Paper Desk on «Пульт».
 */
const script = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'skin-init.js'), 'utf8');

function run(): void {
  // Indirect eval: a classic script's scope, as the browser runs it.
  (0, eval)(script);
}

describe('skin-init.js', () => {
  const root = document.documentElement;

  afterEach(() => {
    root.removeAttribute('data-skin');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('sets data-skin for a stored «Пульт»', () => {
    localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'pult' }),
    );
    run();
    expect(root.getAttribute('data-skin')).toBe('pult');
  });

  it.each([
    ['nothing stored', null],
    ['the classic look', JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'classic' })],
    ['no skin yet', JSON.stringify({ version: PERSISTED_STATE_VERSION })],
    ['an unknown skin', JSON.stringify({ version: PERSISTED_STATE_VERSION, skin: 'neon' })],
    ['another version', JSON.stringify({ version: PERSISTED_STATE_VERSION + 1, skin: 'pult' })],
    ['garbage', '{not json'],
  ])('leaves <html> alone for %s', (_name, stored) => {
    if (stored !== null) {
      localStorage.setItem(PERSISTED_STATE_KEY, stored);
    }
    run();
    expect(root.hasAttribute('data-skin')).toBe(false);
  });

  it('never throws when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(run).not.toThrow();
    expect(root.hasAttribute('data-skin')).toBe(false);
  });
});
