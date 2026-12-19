import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  parsePersistedState,
  PERSISTED_STATE_STORAGE,
  PersistedStateStore,
} from '@console/shared/persisted-state';
import { SkinSetting } from './skin-setting';

describe('SkinSetting', () => {
  function setup(initial: string | null = null) {
    const storage = memoryPersistedStateStorage(initial);
    TestBed.configureTestingModule({
      providers: [provideConsoleI18n(), { provide: PERSISTED_STATE_STORAGE, useValue: storage }],
    });
    const fixture = TestBed.createComponent(SkinSetting);
    fixture.componentRef.setInput('describedBy', 'device-lead');
    fixture.detectChanges();
    return { fixture, storage, store: TestBed.inject(PersistedStateStore) };
  }

  const radio = (root: HTMLElement, skin: string): HTMLInputElement =>
    root.querySelector<HTMLInputElement>(`[data-testid="skin-${skin}"] input`) as HTMLInputElement;

  it('offers «Классический» and «Пульт» with «Пульт» chosen by default (#1253)', async () => {
    const { fixture } = setup();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('legend')?.textContent).toContain('Выберите вид консоли');
    expect(root.querySelector('[data-testid="skin-classic"]')?.textContent).toContain('Классический');
    expect(root.querySelector('[data-testid="skin-pult"]')?.textContent).toContain('Пульт');
    expect(radio(root, 'pult').checked).toBe(true);
    expect(radio(root, 'classic').checked).toBe(false);
  });

  it('reaches "this device only" from each radio directly, not only from the group (#1534)', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    expect(radio(root, 'classic').getAttribute('aria-describedby')).toBe('device-lead');
    expect(radio(root, 'pult').getAttribute('aria-describedby')).toBe('device-lead');
  });

  it('stores the classic look on the device when chosen, and «Пульт» again when switched back', () => {
    const { fixture, storage, store } = setup();
    const root = fixture.nativeElement as HTMLElement;

    radio(root, 'classic').click();
    fixture.detectChanges();
    expect(store.skin()).toBe('classic');
    expect(parsePersistedState(storage.read()).skin).toBe('classic');
    expect(radio(root, 'classic').checked).toBe(true);

    radio(root, 'pult').click();
    fixture.detectChanges();
    expect(store.skin()).toBe('pult');
    expect(parsePersistedState(storage.read()).skin).toBe('pult');
    expect(radio(root, 'pult').checked).toBe(true);
  });

  it('shows a stored classic look', () => {
    const { fixture } = setup(
      JSON.stringify({
        version: 1,
        activeSlug: null,
        pinned: [],
        collapsed: false,
        projects: {},
        skin: 'classic',
      }),
    );
    expect(radio(fixture.nativeElement as HTMLElement, 'classic').checked).toBe(true);
  });

  it('shows a stored «Пульт»', () => {
    const { fixture } = setup(
      JSON.stringify({
        version: 1,
        activeSlug: null,
        pinned: [],
        collapsed: false,
        projects: {},
        skin: 'pult',
      }),
    );
    expect(radio(fixture.nativeElement as HTMLElement, 'pult').checked).toBe(true);
  });
});
