import { TestBed } from '@angular/core/testing';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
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

  afterEach(() => root.removeAttribute(SKIN_ATTRIBUTE));

  function setup(initial: string | null = null): PersistedStateStore {
    TestBed.configureTestingModule({
      providers: [{ provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage(initial) }],
    });
    TestBed.inject(SkinApplier);
    return TestBed.inject(PersistedStateStore);
  }

  it('leaves <html> alone by default', () => {
    setup();
    TestBed.tick();
    expect(root.hasAttribute(SKIN_ATTRIBUTE)).toBe(false);
  });

  it('applies the stored choice on start', () => {
    setup(
      JSON.stringify({
        version: 1,
        activeSlug: null,
        pinned: [],
        collapsed: false,
        projects: {},
        skin: 'pult',
      }),
    );
    TestBed.tick();
    expect(root.getAttribute(SKIN_ATTRIBUTE)).toBe('pult');
  });

  it('follows a later change in both directions', () => {
    const store = setup();
    store.setSkin('pult');
    TestBed.tick();
    expect(root.getAttribute(SKIN_ATTRIBUTE)).toBe('pult');
    store.setSkin('classic');
    TestBed.tick();
    expect(root.hasAttribute(SKIN_ATTRIBUTE)).toBe(false);
  });
});
