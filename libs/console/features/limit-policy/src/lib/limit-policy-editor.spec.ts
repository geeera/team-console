import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  accountLimitsFixture,
  RunnerLimitsApi,
  RunnerLimitsStore,
  type LimitPolicySaveResult,
} from '@console/entities/runner-limits';
import { provideConsoleI18n } from '@console/shared/i18n';
import { DEFAULT_LIMIT_POLICY, type AccountLimitPolicyDto } from '@shared/contracts';
import { LimitPolicyEditor } from './limit-policy-editor';

const NOW = new Date();

const settle = async (fixture: ComponentFixture<unknown>): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await fixture.whenStable();
};

describe('LimitPolicyEditor', () => {
  let fixture: ComponentFixture<LimitPolicyEditor>;
  let saves: LimitPolicySaveResult[];
  // What the Worker stores: a successful save changes what the next read answers.
  let stored: AccountLimitPolicyDto | undefined;
  const api = {
    get: vi.fn(async () => ({
      ok: true as const,
      value: accountLimitsFixture(NOW, stored === undefined ? {} : { policy: stored }),
    })),
    savePolicy: vi.fn(async (): Promise<LimitPolicySaveResult> => {
      const result = saves.shift() ?? { ok: false, failure: 'error' };
      stored = result.ok ? result.value : stored;
      return result;
    }),
  };

  beforeEach(async () => {
    saves = [];
    stored = undefined;
    api.savePolicy.mockClear();
    TestBed.configureTestingModule({
      providers: [provideConsoleI18n(), RunnerLimitsStore, { provide: RunnerLimitsApi, useValue: api }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const store = TestBed.inject(RunnerLimitsStore);
    await store.start('acc-1');
    fixture = TestBed.createComponent(LimitPolicyEditor);
    fixture.componentRef.setInput('runners', accountLimitsFixture(NOW).runners);
    await settle(fixture);
  });

  afterEach(() => {
    TestBed.inject(RunnerLimitsStore).stop();
    document.querySelectorAll('.cdk-overlay-container').forEach((overlay) => overlay.remove());
  });

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const testId = (id: string): HTMLElement | null => host().querySelector(`[data-testid="${id}"]`);
  const typeBoundary = async (index: number, value: string): Promise<void> => {
    const input = testId(`limit-policy-boundary-${index}`) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // A browser's blur: `blur` for the kit field itself, then the bubbling `focusout` the band listens to.
    input.dispatchEvent(new Event('blur'));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle(fixture);
  };

  it('shows the default rule as fields, the preview of the current readings, and no save bar', () => {
    expect((testId('limit-policy-boundary-0') as HTMLInputElement).value).toBe('50');
    expect(testId('limit-policy-sessions-0')?.querySelector('[role="spinbutton"]')?.textContent?.trim()).toBe(
      '4 сессии',
    );
    expect(testId('limit-policy-preview')?.textContent).toContain('mac-mini — до 2');
    expect(testId('limit-policy-changed')?.textContent?.trim()).toBe('Правило по умолчанию');
    expect(testId('save-bar')).toBeNull();
  });

  it('reads 0 sessions as «ждать сброса»', async () => {
    testId('limit-policy-sessions-2')
      ?.querySelector<HTMLButtonElement>('[data-testid="stepper-decrease"]')
      ?.click();
    await settle(fixture);
    expect(testId('limit-policy-sessions-2')?.querySelector('[role="spinbutton"]')?.textContent?.trim()).toBe(
      'ждать сброса',
    );
    expect(testId('save-bar-count')?.textContent?.trim()).toBe('1 изменение');
  });

  it('says what is wrong under a field on blur and keeps the review off until it is fixed', async () => {
    await typeBoundary(1, '40');
    const input = testId('limit-policy-boundary-1') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // The message first, then the field's % unit (#1423 S7).
    const [messageId, unitId] = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(document.getElementById(messageId ?? '')?.textContent?.trim()).toBe(
      'Граница должна быть больше, чем в строке выше (50 %).',
    );
    expect(document.getElementById(unitId ?? '')?.textContent?.trim()).toBe('%');
    expect(testId('save-bar-review')?.getAttribute('aria-disabled')).toBe('true');
    expect(testId('save-bar-reason')?.textContent?.trim()).toBe('Исправьте поля: 1');
  });

  it('is the kit number field with its % unit, and text that is no number is the boundary error (#1423 S7)', async () => {
    const input = testId('limit-policy-boundary-0') as HTMLInputElement;
    expect(input.closest('tc-number-input')?.classList).toContain('tc-number-input--sm');
    const unit = host().querySelector('.tc-number-input__suffix');
    expect(unit?.textContent?.trim()).toBe('%');
    expect(input.getAttribute('aria-label')).toBe('Граница строки 1, процентов');
    expect(input.getAttribute('aria-describedby')).toBe(unit?.id);

    await typeBoundary(0, 'abc');
    expect(input.value).toBe('abc');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(unit?.id);
    expect(input.getAttribute('aria-describedby')?.split(' ')[0]).toBe('tc-limit-policy-error-boundary-0');
    expect(document.getElementById('tc-limit-policy-error-boundary-0')?.textContent?.trim()).toBe(
      'Введите целое число от 1 до 99.',
    );
    expect(testId('save-bar-review')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('steps a boundary with ↑ and saves it as the same whole number (#1423 S7)', async () => {
    const saved: AccountLimitPolicyDto = {
      policy: {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [{ belowPercent: 51, sessions: 4 }, ...DEFAULT_LIMIT_POLICY.tiers.slice(1)],
      },
      isDefault: false,
      revision: 1,
      changed: { at: NOW.toISOString(), byYou: true },
    };
    saves.push({ ok: true, value: saved });
    const input = testId('limit-policy-boundary-0') as HTMLInputElement;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await settle(fixture);
    expect(input.value).toBe('51');
    testId('save-bar-review')?.click();
    await settle(fixture);
    document.querySelector<HTMLButtonElement>('.tc-confirm__ok')?.click();
    await settle(fixture);
    expect(api.savePolicy).toHaveBeenCalledWith('acc-1', { policy: saved.policy, revision: 0 });
  });

  it('saves after the confirm, compare-and-set on the read revision', async () => {
    const saved: AccountLimitPolicyDto = {
      policy: {
        ...DEFAULT_LIMIT_POLICY,
        tiers: [{ belowPercent: 40, sessions: 4 }, ...DEFAULT_LIMIT_POLICY.tiers.slice(1)],
      },
      isDefault: false,
      revision: 1,
      changed: { at: NOW.toISOString(), byYou: true },
    };
    saves.push({ ok: true, value: saved });
    await typeBoundary(0, '40');
    testId('save-bar-review')?.click();
    await settle(fixture);
    const dialog = document.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(dialog.textContent?.replace(/\s+/g, ' ')).toContain(
      'Граница строки 1, процентов: было 50 % → стало 40 %',
    );
    dialog.querySelector<HTMLButtonElement>('.tc-confirm__ok')?.click();
    await settle(fixture);
    expect(api.savePolicy).toHaveBeenCalledWith('acc-1', { policy: saved.policy, revision: 0 });
    expect(testId('save-bar')).toBeNull();
    expect(testId('limit-policy-changed')?.textContent).toContain('Изменено: вы');
  });

  it('keeps the draft and the sheet on a stale revision, with the words to save over it', async () => {
    saves.push({ ok: false, failure: 'stale' });
    await typeBoundary(0, '40');
    testId('save-bar-review')?.click();
    await settle(fixture);
    document.querySelector<HTMLButtonElement>('.tc-confirm__ok')?.click();
    await settle(fixture);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      'Правило только что изменили в другом окне.',
    );
    expect((testId('limit-policy-boundary-0') as HTMLInputElement).value).toBe('40');
  });
});
