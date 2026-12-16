import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { decisionEntryFixture, DecisionLogApi } from '@console/entities/decision-log';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import { PROBLEM_TYPE_PREFIX, type DecisionLogEntryDto, type DecisionLogLinkDto } from '@shared/contracts';
import { SupersedeSheet } from './supersede-sheet';

const EARLIER = decisionEntryFixture({ id: 5, decidedAt: '2026-12-05T10:00:00.000Z', ownerSaid: 'Берём D1' });
const LATER = decisionEntryFixture({
  id: 9,
  decidedAt: '2026-12-09T10:00:00.000Z',
  ownerSaid: 'Переходим на R2',
});
const OTHER_TASK = decisionEntryFixture({
  id: 8,
  decidedAt: '2026-12-08T10:00:00.000Z',
  item: { ...EARLIER.item, number: EARLIER.item.number + 1, title: 'Другая задача' },
  ownerSaid: 'Срок — 30 дней',
});

const linkOf = (decisionId: number, supersededBy: number): DecisionLogLinkDto => ({
  id: 1,
  decisionId,
  supersededBy,
  reason: '',
  linkedAt: '2026-12-10T10:00:00.000Z',
});

interface SupersedeCall {
  readonly id: number;
  readonly later: number;
  readonly key: string;
}

async function render(
  entries: readonly DecisionLogEntryDto[] | HttpErrorResponse,
  answers: (HttpErrorResponse | DecisionLogLinkDto)[] = [],
) {
  const calls: SupersedeCall[] = [];
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      provideRouter([]),
      { provide: DialogRef, useValue: { close, disableClose: false } },
      { provide: DIALOG_DATA, useValue: { decision: EARLIER } },
      {
        provide: DecisionLogApi,
        useValue: {
          list: async () => {
            if (entries instanceof HttpErrorResponse) {
              throw entries;
            }
            return { decisions: entries, next: null, prev: null, total: entries.length };
          },
          supersede: async (id: number, later: number, key: string) => {
            calls.push({ id, later, key });
            const answer = answers.shift();
            if (answer === undefined || answer instanceof HttpErrorResponse) {
              throw answer ?? new Error('no answer queued');
            }
            return answer;
          },
        },
      },
    ],
  });
  await firstValueFrom(TestBed.inject(TranslocoService).load('ru'));
  const fixture = TestBed.createComponent(SupersedeSheet);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const testid = (id: string): HTMLElement | null => root.querySelector(`[data-testid="${id}"]`);
  const pick = async (id: number): Promise<void> => {
    root.querySelector<HTMLInputElement>(`[data-candidate="${String(id)}"] input`)?.click();
    await settle();
  };
  const submit = async (): Promise<void> => {
    testid('supersede-submit')?.click();
    await settle();
  };
  return { fixture, root, testid, pick, submit, calls, close };
}

const problem = (status: number, slug: string, extensions: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extensions },
  });

describe('SupersedeSheet', () => {
  it('shows each candidate with its date, key, title, decision line and words', async () => {
    const { root } = await render([LATER, OTHER_TASK, EARLIER]);
    const row = root.querySelector('[data-candidate="8"]');
    expect(row?.querySelector('.supersede__meta')?.textContent).toContain('TC-1323');
    expect(row?.querySelector('.supersede__title')?.textContent?.trim()).toBe('Другая задача');
    expect(row?.querySelector('.supersede__words')?.textContent?.trim()).toBe('«Срок — 30 дней»');
    expect(row?.textContent).toContain('Одобрено');
  });

  it('shows the title alone when a candidate has no words', async () => {
    const quiet = decisionEntryFixture({ id: 7, decidedAt: '2026-12-07T10:00:00.000Z', ownerSaid: '' });
    const { root } = await render([quiet]);
    const row = root.querySelector('[data-candidate="7"]');
    expect(row?.querySelector('.supersede__title')?.textContent?.trim()).toBe(quiet.item.title);
    expect(row?.querySelector('.supersede__words')).toBeNull();
  });

  it('lists later decisions, the same task first, with nothing picked and «Отметить» refused', async () => {
    const { root, testid, submit, calls } = await render([LATER, OTHER_TASK, EARLIER]);
    const groups = [...root.querySelectorAll('fieldset')].map((group) =>
      [...group.querySelectorAll('[data-candidate]')].map((row) => row.getAttribute('data-candidate')),
    );
    expect(groups).toEqual([['9'], ['8']]);
    expect(root.querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(testid('supersede-submit')?.getAttribute('aria-disabled')).toBe('true');
    expect(root.textContent).toContain('Отметку нельзя снять');
    await submit();
    expect(calls).toEqual([]);
  });

  it('stores the mark once and closes with the linked pair', async () => {
    const { pick, submit, calls, close } = await render([LATER, OTHER_TASK], [linkOf(5, 9)]);
    await pick(9);
    await submit();
    expect(calls).toEqual([{ id: 5, later: 9, key: expect.any(String) }]);
    expect(close).toHaveBeenCalledWith({
      kind: 'marked',
      earlier: { id: 5, decidedAt: EARLIER.decidedAt, ownerSaid: EARLIER.ownerSaid },
      later: { id: 9, decidedAt: LATER.decidedAt, ownerSaid: LATER.ownerSaid },
    });
  });

  it('retries an unknown outcome with the same Idempotency-Key', async () => {
    const { pick, submit, testid, calls, close } = await render(
      [LATER],
      [new HttpErrorResponse({ status: 0 }), linkOf(5, 9)],
    );
    await pick(9);
    await submit();
    expect(testid('supersede-failed')).not.toBeNull();
    expect(testid('supersede-submit')?.textContent).toContain('Повторить');
    await submit();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.key).toBe(calls[0]?.key);
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ kind: 'marked' }));
  });

  it('shows the replacement a 409 names, leaves only «Закрыть», and closes stale', async () => {
    const { pick, submit, testid, close } = await render(
      [LATER],
      [
        problem(409, 'decision-link-exists', {
          supersededBy: 12,
          supersededByDecidedAt: '2026-12-07T10:00:00.000Z',
        }),
      ],
    );
    await pick(9);
    await submit();
    expect(testid('supersede-exists')?.querySelector('a')).not.toBeNull();
    expect(testid('supersede-submit')).toBeNull();
    testid('supersede-close')?.click();
    expect(close).toHaveBeenCalledWith({ kind: 'stale' });
  });

  it('clears the pick when the server says it is no longer later', async () => {
    const { root, pick, submit, testid } = await render([LATER], [problem(422, 'decision-link-invalid')]);
    await pick(9);
    await submit();
    expect(testid('supersede-not-later')).not.toBeNull();
    expect(root.querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
    expect(testid('supersede-submit')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('says so when no later decision exists, with only «Закрыть»', async () => {
    const { testid, close } = await render([EARLIER]);
    expect(testid('supersede-none')).not.toBeNull();
    expect(testid('supersede-submit')).toBeNull();
    testid('supersede-close')?.click();
    expect(close).toHaveBeenCalledWith(undefined);
  });

  it('narrows the list by the search field', async () => {
    const { root, testid, fixture } = await render([LATER, OTHER_TASK]);
    const search = testid('supersede-search')?.querySelector('input') as HTMLInputElement;
    search.value = 'R2';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(
      [...root.querySelectorAll('[data-candidate]')].map((row) => row.getAttribute('data-candidate')),
    ).toEqual(['9']);
  });

  it('offers a retry when candidates cannot be read, and cancel writes nothing', async () => {
    const { testid, calls, close } = await render(new HttpErrorResponse({ status: 503 }));
    expect(testid('supersede-load-failed')).not.toBeNull();
    testid('supersede-close')?.click();
    expect(calls).toEqual([]);
    expect(close).toHaveBeenCalledWith(undefined);
  });
});
