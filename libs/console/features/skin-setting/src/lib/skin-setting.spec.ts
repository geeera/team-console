import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { type Skin, SKIN_KEY, SkinStore } from '@console/shared/persisted-state';
import { SkinSetting } from './skin-setting';

describe('SkinSetting', () => {
  afterEach(() => localStorage.clear());

  function setup(stored?: Skin) {
    if (stored !== undefined) {
      localStorage.setItem(SKIN_KEY, stored);
    }
    TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
    const fixture = TestBed.createComponent(SkinSetting);
    fixture.componentRef.setInput('describedBy', 'device-lead');
    fixture.detectChanges();
    return { fixture, store: TestBed.inject(SkinStore) };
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
    const { fixture, store } = setup();
    const root = fixture.nativeElement as HTMLElement;

    radio(root, 'classic').click();
    fixture.detectChanges();
    expect(store.skin()).toBe('classic');
    expect(localStorage.getItem(SKIN_KEY)).toBe('classic');
    expect(radio(root, 'classic').checked).toBe(true);

    radio(root, 'pult').click();
    fixture.detectChanges();
    expect(store.skin()).toBe('pult');
    expect(localStorage.getItem(SKIN_KEY)).toBe('pult');
    expect(radio(root, 'pult').checked).toBe(true);
  });

  it('shows a stored classic look', () => {
    const { fixture } = setup('classic');
    expect(radio(fixture.nativeElement as HTMLElement, 'classic').checked).toBe(true);
  });

  it('shows a stored «Пульт»', () => {
    const { fixture } = setup('pult');
    expect(radio(fixture.nativeElement as HTMLElement, 'pult').checked).toBe(true);
  });
});
