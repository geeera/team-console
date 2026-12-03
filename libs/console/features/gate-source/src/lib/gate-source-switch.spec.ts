import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { GateSource, GateSourceStatusDto } from '@shared/contracts';
import { GateApi, gateSourceStatusFixture, type GateResult } from '@console/entities/gate';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmOptions } from '@console/shared/ui';
import { GateSourceSwitch } from './gate-source-switch';

class FakeGateApi {
  status: GateResult<GateSourceStatusDto> = { ok: true, value: gateSourceStatusFixture() };
  setResult: GateResult<{ gateSource: GateSource }> = { ok: true, value: { gateSource: 'console' } };
  readonly sets: GateSource[] = [];
}

/** Runs the confirm's action like the dialog does, keeping a refusal's message as the dialog would show it. */
class FakeSheet {
  readonly opened: ConfirmOptions[] = [];
  refusal: string | null = null;

  async confirm(options: ConfirmOptions): Promise<boolean> {
    this.opened.push(options);
    try {
      await options.action?.('');
      return true;
    } catch (error: unknown) {
      if (error instanceof ConfirmFailure) {
        this.refusal = error.message;
        return false;
      }
      throw error;
    }
  }
}

describe('GateSourceSwitch', () => {
  async function render(setup: (api: FakeGateApi) => void = () => undefined) {
    const fake = new FakeGateApi();
    setup(fake);
    const api = {
      status: async () => fake.status,
      setSource: async (_slug: string, source: GateSource) => {
        fake.sets.push(source);
        return fake.setResult;
      },
    };
    const sheet = new FakeSheet();
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        { provide: GateApi, useValue: api },
        { provide: Sheet, useValue: sheet },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(GateSourceSwitch);
    fixture.componentRef.setInput('slug', 'team-console');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const byTestId = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, root, fake, sheet, byTestId };
  }

  it('draws nothing for a member (the Worker’s 403), not even a loading state', async () => {
    const { byTestId } = await render((api) => {
      api.status = { ok: false, failure: { kind: 'forbidden', slug: 'owner-only' } };
    });
    expect(byTestId('gate-switch')).toBeNull();
  });

  it('switches to the console behind a confirm when ready and the window is met', async () => {
    const { fixture, byTestId, fake, sheet } = await render();
    expect(byTestId('gate-switch-readiness')?.textContent).toContain('Готово');
    const button = byTestId('gate-switch-to-console');
    expect(button?.getAttribute('aria-disabled')).toBeNull();
    fake.status = { ok: true, value: gateSourceStatusFixture({ gateSource: 'console' }) };
    button?.click();
    await fixture.whenStable();
    expect(sheet.opened[0]?.title).toBe('Переключить гейт на консоль?');
    expect(fake.sets).toEqual(['console']);
    expect(byTestId('gate-switch-current')?.textContent).toContain('решает гейт консоли');
    expect(byTestId('gate-switch-announcement')?.textContent).toContain('Источник гейта: консоль');
  });

  it('holds the switch back with its reasons and never calls the API', async () => {
    const { fixture, byTestId, fake, sheet } = await render((api) => {
      api.status = {
        ok: true,
        value: gateSourceStatusFixture({
          readiness: {
            ready: false,
            runners: [{ kind: 'runner', id: 'r1', name: 'linux-box', missingRoles: ['security'] }],
          },
          shadow: {
            since: '2026-11-30T10:00:00.000Z',
            mergedPrs: 3,
            days: 2,
            lastMismatch: null,
            met: false,
          },
        }),
      };
    });
    const button = byTestId('gate-switch-to-console');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.getAttribute('aria-describedby')).toBe('tc-gate-switch-blocked');
    const reasons = byTestId('gate-switch-blocked')?.textContent ?? '';
    expect(reasons).toContain('ключи QA, REVIEW и SECURITY');
    expect(reasons).toContain('3 из 10 PR, 2 из 7 дней');
    expect(byTestId('gate-switch-runners')?.textContent).toContain('нет ключа: SECURITY');
    button?.click();
    await fixture.whenStable();
    expect(sheet.opened).toHaveLength(0);
    expect(fake.sets).toEqual([]);
  });

  it('always lets the owner go back to GitHub, and shows a refusal instead of swallowing it', async () => {
    const { fixture, byTestId, fake, sheet } = await render((api) => {
      api.status = {
        ok: true,
        value: gateSourceStatusFixture({ gateSource: 'console', readiness: { ready: false, runners: [] } }),
      };
      api.setResult = { ok: false, failure: { kind: 'forbidden', slug: 'owner-only' } };
    });
    expect(byTestId('gate-switch-warning')).not.toBeNull();
    byTestId('gate-switch-to-github')?.click();
    await fixture.whenStable();
    expect(fake.sets).toEqual(['github']);
    expect(sheet.refusal).toBe('Переключать источник гейта может только владелец проекта.');
    expect(byTestId('gate-switch-current')?.textContent).toContain('решает гейт консоли');
  });

  it('shows the Worker’s hold in the confirm with the hold copy, and re-reads the status (#1137)', async () => {
    const { fixture, byTestId, fake, sheet } = await render((api) => {
      api.setResult = {
        ok: false,
        failure: {
          kind: 'held',
          slug: 'gate-source-held',
          held: { blockers: ['role-keys', 'shadow-window'], mergedPrs: 4, days: 2 },
        },
      };
    });
    fake.status = {
      ok: true,
      value: gateSourceStatusFixture({
        readiness: {
          ready: false,
          runners: [{ kind: 'runner', id: 'r1', name: 'linux-box', missingRoles: ['security'] }],
        },
      }),
    };
    byTestId('gate-switch-to-console')?.click();
    await fixture.whenStable();
    expect(fake.sets).toEqual(['console']);
    expect(sheet.refusal).toBe(
      'Нельзя переключить: не у всех раннеров есть ключи QA, REVIEW и SECURITY. ' +
        'Нельзя переключить: окно наблюдения не пройдено (4 из 10 PR, 2 из 7 дней).',
    );
    expect(byTestId('gate-switch-to-console')?.getAttribute('aria-disabled')).toBe('true');
    expect(byTestId('gate-switch-current')?.textContent).toContain('решает гейт GitHub');
  });
});
