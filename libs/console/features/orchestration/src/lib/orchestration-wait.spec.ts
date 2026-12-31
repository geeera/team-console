import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  OrchestrationApi,
  runningOrchestrationFixture,
  type OrchestrationFailureKind,
  type OrchestrationResult,
} from '@console/entities/orchestration';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { OrchestrationDto, OrchestrationWaitReason } from '@shared/contracts';
import { OrchestrationWait, type OrchestrationWaitInput } from './orchestration-wait';

type Answer = OrchestrationResult<OrchestrationDto>;

const refused = (kind: OrchestrationFailureKind): Answer => ({ ok: false, failure: { kind, slug: null } });

@Component({
  imports: [OrchestrationWait],
  template: `<tc-orchestration-wait
    [wait]="wait()"
    [offReason]="off()"
    (resolved)="resolved = resolved + 1"
    (refusedByStop)="refused = refused + 1"
  />`,
})
class Host {
  readonly wait = signal<OrchestrationWaitInput>({
    project: { slug: 'team-console', name: 'Team Console' },
    reason: 'owner',
    steps: 3,
  });
  readonly off = signal<string | null>(null);
  resolved = 0;
  refused = 0;
}

describe('OrchestrationWait (#1035)', () => {
  async function setup(answer: Answer = { ok: true, value: runningOrchestrationFixture({ steps: 4 }) }) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = {
      continue: vi.fn(async () => {
        await held;
        return answer;
      }),
    };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n(), provideRouter([]), { provide: OrchestrationApi, useValue: api }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = () => root.querySelector<HTMLButtonElement>('[data-testid="orchestration-continue"]');
    const text = (id: string) => root.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? '';
    const settle = async () => {
      release();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, root, api, button, text, settle };
  }

  it.each<[OrchestrationWaitReason, string]>([
    ['owner', 'Команда ждёт вашего ответа (шаг 3)'],
    ['next-missing', 'Шаг 3 завершился без плана — обновите раннер или продолжите'],
    ['step-lost', 'Шаг 3 потерян дважды — проверьте раннер и продолжите'],
    ['step-cancelled', 'Вы отменили шаг 3 — продолжить?'],
    ['item-not-workable', 'Шаг 3: задачу нельзя взять в работу — проверьте её и продолжите'],
    [
      'kind-not-run',
      'Шаг 3 не начался: установленный раннер пока не умеет вести команду. Когда вы обновите его или подключите другой, прогон продолжится сам',
    ],
  ])('words the %s wait in the owner’s approved copy, under the project name', async (reason, copy) => {
    const { fixture, root, text } = await setup();
    fixture.componentInstance.wait.set({
      project: { slug: 'team-console', name: 'Team Console' },
      reason,
      steps: 3,
    });
    fixture.detectChanges();
    expect(text('orchestration-wait-body')).toBe(copy);
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Team Console');
    expect(root.querySelector('[data-testid="orchestration-wait"]')?.getAttribute('data-reason')).toBe(
      reason,
    );
    // #1734: only the runner's refusal is settled on the runners page.
    expect(root.querySelector('[data-testid="orchestration-wait-open-runners"]')?.getAttribute('href')).toBe(
      reason === 'kind-not-run' ? '/settings/runners' : undefined,
    );
  });

  it('a stall the runner escalated says so instead of «обновите раннер», and links the run (#1320 S3)', async () => {
    const { fixture, root, text } = await setup();
    fixture.componentInstance.wait.set({
      project: { slug: 'team-console', name: 'Team Console' },
      reason: 'next-missing',
      steps: 3,
      stall: { nudges: 2 },
    });
    fixture.detectChanges();
    expect(text('orchestration-wait-body')).toBe(
      'Шаг 3 остановился без плана, хотя раннер напоминал о нём (напоминаний: 2). Посмотрите прогон и продолжите',
    );
    expect(text('orchestration-wait-body')).not.toContain('обновите раннер');
    const actions = [...root.querySelectorAll('.orchestration-wait__actions > *')];
    expect(actions.map((action) => action.textContent?.trim())).toEqual(['Продолжить', 'Открыть прогон']);
    expect(actions[1]?.getAttribute('href')).toBe('/p/team-console/run');
  });

  it('a wait without a stall has no run link', async () => {
    const { root } = await setup();
    expect(root.querySelector('[data-testid="orchestration-wait-open-run"]')).toBeNull();
  });

  it('continues the run once, then asks the host to read Needs you again', async () => {
    const { fixture, api, button, settle } = await setup();
    button()?.click();
    button()?.click();
    await settle();
    expect(api.continue).toHaveBeenCalledTimes(1);
    expect(api.continue).toHaveBeenCalledWith('team-console');
    expect(fixture.componentInstance.resolved).toBe(1);
  });

  it.each<OrchestrationFailureKind>(['idle', 'paused'])(
    'reads the list again on %s, a refusal that only means the row is stale',
    async (kind) => {
      const { fixture, text, button, settle } = await setup(refused(kind));
      button()?.click();
      await settle();
      expect(fixture.componentInstance.resolved).toBe(1);
      expect(text('orchestration-wait-failure')).toBe('');
    },
  );

  it('says why under the button on any other refusal, and keeps the row', async () => {
    const { fixture, text, button, settle } = await setup(refused('offline'));
    button()?.click();
    await settle();
    expect(fixture.componentInstance.resolved).toBe(0);
    expect(text('orchestration-wait-failure')).not.toBe('');
    expect(button()?.getAttribute('aria-describedby')).toMatch(/^tc-orchestration-wait-failure-/);
  });

  it('off while the account’s work is stopped (#1559): says why and sends nothing', async () => {
    const { fixture, api, root } = await setup();
    fixture.componentInstance.off.set('stop.off.owner');
    fixture.detectChanges();
    const button = root.querySelector<HTMLButtonElement>('[data-testid="orchestration-continue"]');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(
      root.querySelector(`#${button?.getAttribute('aria-describedby') ?? 'none'}`)?.textContent,
    ).toContain('Сначала возобновите её');
    button?.click();
    expect(api.continue).not.toHaveBeenCalled();
  });

  it('refused because work is stopped, tells the host; the reason then says it once, and not after a resume', async () => {
    const { fixture, text, button, settle } = await setup(refused('account-stopped'));
    button()?.click();
    await settle();
    expect(text('orchestration-wait-failure')).toBe('Работа остановлена. Сначала возобновите её.');
    expect(fixture.componentInstance.refused).toBe(1);
    expect(fixture.componentInstance.resolved).toBe(0);

    fixture.componentInstance.off.set('stop.off.owner');
    fixture.detectChanges();
    expect(text('orchestration-wait-reason')).toBe('Работа остановлена. Сначала возобновите её.');
    expect(text('orchestration-wait-failure')).toBe('');
    fixture.componentInstance.off.set(null);
    fixture.detectChanges();
    expect(text('orchestration-wait-failure')).toBe('');
  });
});
