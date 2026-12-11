import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Sheet } from '@console/shared/ui';
import type { OwnerQuestionDto } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import {
  DECISION_CONFIRM_EFFECT_ID,
  DecisionConfirmSheet,
  decisionConfirmTitleKey,
  isDangerousDecision,
  type DecisionConfirmData,
} from './decision-confirm-sheet';

const QUESTIONS: readonly OwnerQuestionDto[] = [
  {
    number: 1,
    text: 'Переходим на Paid?',
    options: [
      { letter: 'a', text: 'Да, $5 в месяц', recommended: true },
      { letter: 'b', text: 'Нет, остаёмся на Free', recommended: false },
    ],
  },
];

function overlay(): HTMLElement {
  return document.querySelector('.cdk-overlay-container') as HTMLElement;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('DecisionConfirmSheet (#1323)', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({ providers: [provideConsoleI18n()] }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
  });

  afterEach(() => overlay()?.remove());

  function open(overrides: Partial<DecisionConfirmData> = {}) {
    const send = vi.fn(async () => undefined);
    const data: DecisionConfirmData = {
      categories: ['money'],
      questions: QUESTIONS,
      overrides: {},
      comment: '',
      ifApproved: 'Лимит вырастет.',
      costAndRisk: null,
      send,
      ...overrides,
    };
    const ref = TestBed.inject(Sheet).open<boolean, DecisionConfirmData>(DecisionConfirmSheet, {
      title: 'Confirm',
      role: 'alertdialog',
      describedBy: DECISION_CONFIRM_EFFECT_ID,
      data,
    });
    return { ref, closed: firstValueFrom(ref.closed), send };
  }

  it('titles by the strictest category and takes the danger tone for money and access only', () => {
    expect(decisionConfirmTitleKey(['legal', 'money'])).toBe('answer.decision.confirm.money.title');
    expect(decisionConfirmTitleKey(['release'])).toBe('answer.decision.confirm.release.title');
    expect(decisionConfirmTitleKey([])).toBe('answer.decision.confirm.recommendedTitle');
    expect(isDangerousDecision(['access'])).toBe(true);
    expect(isDangerousDecision(['legal', 'release'])).toBe(false);
  });

  it('names each effect, the outcome, the missing cost and the answer, and writes only from «Подтвердить»', async () => {
    const { closed, send } = open({ categories: ['money', 'legal'], overrides: { 1: 'b' } });
    await settle();
    const root = overlay();

    const effects = [...root.querySelectorAll(`#${DECISION_CONFIRM_EFFECT_ID} p`)];
    expect(effects.map((effect) => effect.getAttribute('data-category'))).toEqual(['money', 'legal']);
    expect(root.querySelector('[data-testid="decision-cost"]')?.textContent).toContain('Цена не указана');
    const line = root.querySelector('[data-testid="decision-lines"] li')?.textContent ?? '';
    expect(line).toContain('Вопрос 1 → (b)');
    expect(line).toContain('Нет, остаёмся на Free');
    expect(line).toContain('(рекомендовали (a))');
    const confirm = root.querySelector<HTMLButtonElement>('[data-testid="decision-confirm"]');
    expect(confirm?.className).toContain('danger');
    expect(send).not.toHaveBeenCalled();

    confirm?.click();
    expect(await closed).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('goes back without writing', async () => {
    const { closed, send } = open({ categories: ['release'] });
    await settle();

    overlay().querySelector<HTMLButtonElement>('[data-testid="decision-back"]')?.click();

    expect(await closed).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(overlay().querySelector('[data-testid="decision-cost"]')).toBeNull();
  });
});
