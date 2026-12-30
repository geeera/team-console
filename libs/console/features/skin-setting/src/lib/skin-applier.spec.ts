import { TestBed } from '@angular/core/testing';
import { type Skin, SKIN_KEY, SkinStore } from '@console/shared/persisted-state';
import { applySkin, SKIN_ATTRIBUTE, SkinApplier } from './skin-applier';

describe('applySkin', () => {
  it('sets data-skin for «Пульт» and removes it for the classic look', () => {
    const root = document.createElement('html');
    applySkin(root, 'pult');
    expect(root.getAttribute(SKIN_ATTRIBUTE)).toBe('pult');
    applySkin(root, 'classic');
    expect(root.hasAttribute(SKIN_ATTRIBUTE)).toBe(false);
  });
});

describe('SkinApplier', () => {
  const root = document.documentElement;

  afterEach(() => {
    root.removeAttribute(SKIN_ATTRIBUTE);
    localStorage.clear();
  });

  function setup(stored?: Skin): SkinStore {
    if (stored !== undefined) {
      localStorage.setItem(SKIN_KEY, stored);
    }
    TestBed.inject(SkinApplier);
    return TestBed.inject(SkinStore);
  }

  it('puts «Пульт» on <html> when nothing is stored (#1253)', () => {
    setup();
    TestBed.tick();
    expect(root.getAttribute(SKIN_ATTRIBUTE)).toBe('pult');
  });

  it('keeps a stored classic look on start', () => {
    root.setAttribute(SKIN_ATTRIBUTE, 'pult');
    setup('classic');
    TestBed.tick();
    expect(root.hasAttribute(SKIN_ATTRIBUTE)).toBe(false);
  });

  it('follows a later change in both directions', () => {
    const store = setup();
    store.setSkin('classic');
    TestBed.tick();
    expect(root.hasAttribute(SKIN_ATTRIBUTE)).toBe(false);
    store.setSkin('pult');
    TestBed.tick();
    expect(root.getAttribute(SKIN_ATTRIBUTE)).toBe('pult');
  });
});
