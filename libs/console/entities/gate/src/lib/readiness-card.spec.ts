import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { ReadinessCard } from './readiness-card';
import type { Readiness } from './readiness.model';

async function render(
  readiness: Readiness | null,
  inputs: Record<string, unknown> = {},
): Promise<{ fixture: ComponentFixture<ReadinessCard>; root: HTMLElement }> {
  TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(ReadinessCard);
  fixture.componentRef.setInput('readiness', readiness);
  fixture.componentRef.setInput('base', 'dev');
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  await fixture.whenStable();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

const byId = (root: HTMLElement, id: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (root: HTMLElement, id: string): string => byId(root, id)?.textContent?.trim() ?? '';
const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

const CHECKS: Readiness['checks'] = [
  { key: 'QA', status: 'passed' },
  { key: 'REVIEW', status: 'waiting' },
  { key: 'SECURITY', status: 'not-needed' },
  { key: 'CI', status: 'failed' },
];

describe('ReadinessCard (#1556)', () => {
  it('while loading: bones, the words for a screen reader, no chip and no announcement', async () => {
    const { root } = await render(null);
    expect(byId(root, 'readiness-card')?.getAttribute('aria-busy')).toBe('true');
    expect(byId(root, 'readiness-loading')).not.toBeNull();
    expect(root.querySelector('.tc-sr-only')?.textContent).toContain('Проверяем готовность');
    expect(byId(root, 'readiness-chip')).toBeNull();
    expect(text(root, 'readiness-announcement')).toBe('');
  });

  it('ready: the verdict, its sentence, a success tone in words and checks, and no merge action', async () => {
    const { root } = await render({ kind: 'ready', reasons: [], checks: CHECKS });
    expect(text(root, 'readiness-status')).toBe('Можно слить.');
    expect(text(root, 'readiness-body')).toBe('Проверки прошли, ревью одобрило последнюю версию.');
    expect(text(root, 'readiness-chip')).toBe('Готов');
    expect(root.querySelector('.tc-callout--success')).not.toBeNull();
    expect(root.querySelectorAll('button')).toHaveLength(0);
    expect(root.textContent).not.toContain('Слить в');
  });

  it('not ready: one sentence per reason, never the gate’s English', async () => {
    const { root } = await render({
      kind: 'not-ready',
      reasons: ['review-none', 'ci-fail', 'other'],
      checks: CHECKS,
    });
    expect(text(root, 'readiness-status')).toBe('Пока нельзя слить.');
    const items = [...root.querySelectorAll('[data-testid="readiness-reasons"] li')].map((li) =>
      squash(li.textContent ?? ''),
    );
    expect(items).toEqual([
      'Ревью кода ещё не сделано. Команда запустит его сама.',
      'Автоматические проверки не прошли. Разработчик исправит; подробности в GitHub.',
      'Есть ещё одна причина. Подробности — в разделе для разработчиков.',
    ]);
    expect(text(root, 'readiness-chip')).toBe('Не готов');
  });

  it('lists the four checks with their state in words, not colour alone', async () => {
    const { root } = await render({ kind: 'not-ready', reasons: ['review-none'], checks: CHECKS });
    const rows = [...root.querySelectorAll('[data-testid="readiness-checks"] > div')].map((row) =>
      squash(row.textContent ?? ''),
    );
    expect(rows).toEqual([
      'Тестирование Пройдено',
      'Ревью кода Ещё не было',
      'Безопасность Не нужно',
      'Автоматические проверки Не прошли',
    ]);
  });

  it('CI running: the live dot, «Обновим сами», and the hand-refresh line once the wait is over', async () => {
    const { fixture, root } = await render({ kind: 'ci-running', reasons: [], checks: CHECKS });
    expect(root.querySelector('tc-live-dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(text(root, 'readiness-body')).toBe('Обычно 5–10 минут. Обновим сами.');
    fixture.componentRef.setInput('autoRefreshOver', true);
    await fixture.whenStable();
    expect(text(root, 'readiness-body')).toBe('Нажмите «Обновить», чтобы проверить снова.');
  });

  it('could not check: a danger tone, the sentence and «Повторить», which asks once', async () => {
    const { fixture, root } = await render({ kind: 'unchecked', reasons: [], checks: [] });
    expect(text(root, 'readiness-status')).toBe('Не удалось проверить готовность.');
    expect(root.querySelector('.tc-callout--danger')).not.toBeNull();
    expect(byId(root, 'readiness-checks')).toBeNull();
    const retried = vi.fn();
    fixture.componentInstance.retry.subscribe(retried);
    byId(root, 'readiness-retry')?.click();
    expect(retried).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['conflict', 'PR конфликтует с dev.', 'Не готов'],
    ['draft', 'Это черновик.', 'Черновик'],
    ['fork', 'PR из чужой копии репозитория.', 'Форк'],
    ['merged', 'PR уже слит.', 'Слит'],
    ['closed', 'PR закрыт без слияния.', 'Закрыт'],
  ] as const)('%s: says so in its own words', async (kind, status, chip) => {
    const { root } = await render({ kind, reasons: [], checks: [] });
    expect(text(root, 'readiness-status')).toBe(status);
    expect(text(root, 'readiness-chip')).toBe(chip);
    expect(byId(root, 'readiness-retry')).toBeNull();
  });

  it('a verdict that cannot be confirmed: its own sentence and «Нельзя подтвердить» in the checks', async () => {
    const { root } = await render({
      kind: 'not-ready',
      reasons: ['review-unchecked'],
      checks: [
        { key: 'QA', status: 'passed' },
        { key: 'REVIEW', status: 'unconfirmed' },
        { key: 'SECURITY', status: 'not-needed' },
        { key: 'CI', status: 'passed' },
      ],
    });
    expect(squash(text(root, 'readiness-reasons'))).toBe(
      'Результат ревью кода нельзя подтвердить. Команда опубликует его заново.',
    );
    expect(squash(root.querySelector('[data-check="REVIEW"]')?.textContent ?? '')).toBe(
      'Ревью кода Нельзя подтвердить',
    );
  });

  it('announces a change after the first answer, never the first answer or a re-read that changed nothing', async () => {
    const { fixture, root } = await render({ kind: 'ci-running', reasons: [], checks: CHECKS });
    expect(byId(root, 'readiness-announcement')?.getAttribute('role')).toBe('status');
    expect(text(root, 'readiness-announcement')).toBe('');
    fixture.componentRef.setInput('readiness', { kind: 'ci-running', reasons: [], checks: CHECKS });
    await fixture.whenStable();
    expect(text(root, 'readiness-announcement')).toBe('');
    fixture.componentRef.setInput('readiness', { kind: 'ready', reasons: [], checks: CHECKS });
    await fixture.whenStable();
    expect(text(root, 'readiness-announcement')).toBe('Можно слить.');
  });

  it('announces a change of the reasons alone, briefly, and nothing for an unchanged re-read', async () => {
    const { fixture, root } = await render({ kind: 'not-ready', reasons: ['review-none'], checks: CHECKS });
    fixture.componentRef.setInput('readiness', {
      kind: 'not-ready',
      reasons: ['review-none'],
      checks: CHECKS,
    });
    await fixture.whenStable();
    expect(text(root, 'readiness-announcement')).toBe('');
    fixture.componentRef.setInput('readiness', { kind: 'not-ready', reasons: ['ci-fail'], checks: CHECKS });
    await fixture.whenStable();
    expect(text(root, 'readiness-announcement')).toBe('Список того, чего не хватает, изменился.');
  });

  it('the general sentence alone never says «ещё одна»', async () => {
    const { root } = await render({ kind: 'not-ready', reasons: ['other-alone'], checks: CHECKS });
    expect(text(root, 'readiness-reasons')).not.toContain('ещё одна');
  });
});
