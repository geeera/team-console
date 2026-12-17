import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import { TEAM_CONFIG_BOUNDS } from '@shared/contracts';
import { RoleLimitsSheet, type RoleLimits } from './role-limits-sheet';

describe('RoleLimitsSheet (#1423 S7: the kit NumberInput)', () => {
  let fixture: ComponentFixture<RoleLimitsSheet>;
  let close: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    close = vi.fn();
    const data: RoleLimits = { max_minutes: 30, max_turns: 40, max_parallel: 2 };
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: { close } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(RoleLimitsSheet);
    await fixture.whenStable();
  });

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const field = (key: keyof RoleLimits): HTMLInputElement =>
    root().querySelector(`[data-testid="limit-${key}"]`) as HTMLInputElement;
  const type = async (key: keyof RoleLimits, text: string): Promise<void> => {
    field(key).value = text;
    field(key).dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const done = async (): Promise<void> => {
    root()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
  };

  it('shows each limit in the kit number field, minutes with their unit', () => {
    expect(field('max_minutes').value).toBe('30');
    expect(field('max_turns').value).toBe('40');
    expect(field('max_parallel').value).toBe('2');
    const minutes = field('max_minutes').closest('tc-number-input');
    expect(minutes?.querySelector('.tc-number-input__suffix')?.textContent?.trim()).toBe('мин');
    expect(
      field('max_turns').closest('tc-number-input')?.querySelector('.tc-number-input__suffix'),
    ).toBeNull();
    expect(root().querySelector(`label[for="${field('max_minutes').id}"]`)?.textContent).toContain(
      'Минут на задачу',
    );
  });

  it('closes with the same whole numbers, typed or stepped', async () => {
    await type('max_minutes', '45');
    field('max_turns').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    );
    await fixture.whenStable();
    await done();
    expect(close).toHaveBeenCalledWith({ max_minutes: 45, max_turns: 41, max_parallel: 2 });
  });

  it('keeps the sheet open on a value out of range or no number, marks the field and focuses the first', async () => {
    const { max } = TEAM_CONFIG_BOUNDS.maxParallel;
    await type('max_turns', 'abc');
    await type('max_parallel', String(max + 1));
    await done();
    expect(close).not.toHaveBeenCalled();
    expect(field('max_turns').getAttribute('aria-invalid')).toBe('true');
    expect(field('max_parallel').getAttribute('aria-invalid')).toBe('true');
    expect(field('max_minutes').getAttribute('aria-invalid')).toBeNull();
    expect(document.activeElement).toBe(field('max_turns'));
  });
});
