import { TestBed } from '@angular/core/testing';
import { DEFAULT_SKIN, isSkin, OLD_STATE_KEY, SKIN_KEY, SkinStore } from './skin.store';

const oldState = (skin?: string): string =>
  JSON.stringify({ version: 1, activeSlug: 'a', pinned: ['a'], collapsed: false, projects: {}, skin });

describe('SkinStore (#1179)', () => {
  const store = (): SkinStore => TestBed.inject(SkinStore);

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('is «Пульт» until the owner chooses, and stores no look until then (#1253)', () => {
    expect(DEFAULT_SKIN).toBe('pult');
    expect(store().skin()).toBe('pult');
    expect(localStorage.length).toBe(0);
  });

  it('knows exactly two looks and starts on the default for any other stored one', () => {
    expect([isSkin('classic'), isSkin('pult'), isSkin('paper'), isSkin(undefined)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    localStorage.setItem(SKIN_KEY, 'neon');
    expect(store().skin()).toBe('pult');
  });

  it('keeps a stored classic look', () => {
    localStorage.setItem(SKIN_KEY, 'classic');
    expect(store().skin()).toBe('classic');
  });

  it('writes a choice at once, the default included, so a later default never overrides it', () => {
    store().setSkin('classic');
    expect(store().skin()).toBe('classic');
    expect(localStorage.getItem(SKIN_KEY)).toBe('classic');
    store().setSkin('pult');
    expect(localStorage.getItem(SKIN_KEY)).toBe('pult');
  });

  it('writes nothing when the choice is stored already', () => {
    localStorage.setItem(SKIN_KEY, 'pult');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    store().setSkin('pult');
    expect(write).not.toHaveBeenCalled();
  });

  describe('state from a console that did not say whose it was', () => {
    const OLD_KEYS = [OLD_STATE_KEY, 'tc.answered.v1', 'tc.analytics.v1', 'tc.demo-leaf.v1'];

    it('goes, and the look in it moves to its own key', () => {
      OLD_KEYS.forEach((key) => localStorage.setItem(key, '[]'));
      localStorage.setItem(OLD_STATE_KEY, oldState('classic'));
      localStorage.setItem('tc.lang.v1', 'en');
      expect(store().skin()).toBe('classic');
      expect(Object.keys(localStorage).sort()).toEqual(['tc.lang.v1', SKIN_KEY]);
    });

    it.each([
      ['no look in it', oldState()],
      ['an unknown look', oldState('neon')],
      ['garbage', '{not json'],
    ])('goes with %s, and the look stays the default', (_name, stored) => {
      localStorage.setItem(OLD_STATE_KEY, stored);
      expect(store().skin()).toBe('pult');
      expect(localStorage.length).toBe(0);
    });

    it('goes again when a tab on the older console writes it, and never changes the chosen look', () => {
      store().setSkin('pult');
      localStorage.setItem(OLD_STATE_KEY, oldState('classic'));
      window.dispatchEvent(
        new StorageEvent('storage', { key: OLD_STATE_KEY, newValue: oldState('classic') }),
      );
      expect(localStorage.getItem(OLD_STATE_KEY)).toBeNull();
      expect(localStorage.getItem(SKIN_KEY)).toBe('pult');
    });
  });
});
