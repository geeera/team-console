import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, type ParamMap } from '@angular/router';
import {
  GATE_HEAD,
  GateApi,
  gateFixture,
  verdictListFixture,
  type GateAnswer,
  type GateResult,
} from '@console/entities/gate';
import { ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { PullRequestDto, PullRequestSummaryDto, VerdictListDto } from '@shared/contracts';
import { BehaviorSubject } from 'rxjs';
import { PrSectionPage } from './pr-section.page';

const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-25T10:00:00.000Z' } as const;
const READY: GateAnswer = gateFixture({
  passed: true,
  source: 'github',
  verdicts: { QA: APPROVED, REVIEW: APPROVED, SECURITY: APPROVED },
  missing: [],
  missing_codes: [],
  mergeable: 'clean',
});
const NOT_READY: GateAnswer = {
  ...READY,
  passed: false,
  missing: ['REVIEW'],
  missing_codes: ['review-none'],
};
const CI_RUNNING: GateAnswer = {
  ...READY,
  passed: false,
  missing: ['CI'],
  missing_codes: ['ci-pending'],
  ci: { state: 'pending' },
};

function prOf(number: number, over: Partial<PullRequestDto> = {}): PullRequestDto {
  return {
    number,
    title: `PR ${String(number)}`,
    state: 'open',
    draft: false,
    headRef: 'feature/1-x',
    headSha: GATE_HEAD,
    baseRef: 'dev',
    author: 'octo',
    url: `https://github.com/acme/app/pull/${String(number)}`,
    ci: 'success',
    ciStale: false,
    updatedAt: '2026-12-25T10:00:00.000Z',
    syncedAt: '2026-12-25T10:00:00.000Z',
    ...over,
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

interface GateCall {
  readonly number: number;
  readonly fresh: boolean;
  readonly answer: Deferred<GateResult<GateAnswer>>;
}

/** A GateApi whose gate reads wait for the test; the PR and verdict reads answer at once. */
class FakeGateApi {
  readonly gateCalls: GateCall[] = [];
  prOver: Partial<PullRequestDto> = {};
  verdictRows: VerdictListDto['verdicts'] | null = [];

  pullRequest(_slug: string, number: number): Promise<GateResult<PullRequestDto>> {
    return Promise.resolve({ ok: true, value: prOf(number, this.prOver) });
  }

  gate(_slug: string, number: number, fresh = false): Promise<GateResult<GateAnswer>> {
    const answer = deferred<GateResult<GateAnswer>>();
    this.gateCalls.push({ number, fresh, answer });
    return answer.promise;
  }

  /** #1556 slice 2: each summary read answers this, at once; `failed` is a read that did not succeed. */
  summaryAnswer: string | null | 'failed' = 'Доска открывается быстрее.';
  readonly summaryCalls: number[] = [];

  pullRequestSummary(_slug: string, number: number): Promise<GateResult<PullRequestSummaryDto>> {
    this.summaryCalls.push(number);
    const answer = this.summaryAnswer;
    return Promise.resolve(
      answer === 'failed'
        ? { ok: false, failure: { kind: 'error', slug: null } }
        : { ok: true, value: { number, text: answer, truncated: false } },
    );
  }

  verdicts(_slug: string, number: number): Promise<GateResult<VerdictListDto>> {
    return Promise.resolve(
      this.verdictRows === null
        ? { ok: false, failure: { kind: 'error', slug: null } }
        : { ok: true, value: verdictListFixture({ number, verdicts: this.verdictRows }) },
    );
  }

  answer(index: number, value: GateAnswer | 'failed'): void {
    const call = this.gateCalls[index];
    if (call === undefined) {
      throw new Error(`no gate read #${String(index)}`);
    }
    call.answer.resolve(
      value === 'failed' ? { ok: false, failure: { kind: 'error', slug: null } } : { ok: true, value },
    );
  }
}

describe('PrSectionPage reads (#1556)', () => {
  let api: FakeGateApi;
  let params: BehaviorSubject<ParamMap>;
  let fixture: ComponentFixture<PrSectionPage>;

  async function render(): Promise<HTMLElement> {
    api = new FakeGateApi();
    params = new BehaviorSubject(convertToParamMap({ number: '7' }));
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    TestBed.configureTestingModule({
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        { provide: GateApi, useValue: api },
        { provide: ProjectsStore, useValue: { bySlug: () => undefined } },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: params,
            parent: { paramMap: new BehaviorSubject(convertToParamMap({ slug: 'app' })) },
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(PrSectionPage);
    await settle();
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(ms = 0): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  }

  const status = (root: HTMLElement): string =>
    root.querySelector('[data-testid="readiness-status"]')?.textContent?.trim() ?? '';
  const click = async (root: HTMLElement, id: string): Promise<void> => {
    root.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click();
    await settle();
  };

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Answers every gate read on its way that is fresh (the clicks'), oldest first. */
  async function answerFresh(value: GateAnswer | 'failed'): Promise<void> {
    for (const [index, call] of api.gateCalls.entries()) {
      if (call.fresh && !answered.has(index)) {
        answered.add(index);
        api.answer(index, value);
        await settle();
      }
    }
  }
  const answered = new Set<number>();
  async function answerAt(index: number, value: GateAnswer | 'failed'): Promise<void> {
    answered.add(index);
    api.answer(index, value);
    await settle();
  }

  beforeEach(() => answered.clear());

  it('a poll read started before «Обновить» and answering after it never replaces the fresh answer', async () => {
    const root = await render();
    await answerAt(0, CI_RUNNING);
    expect(status(root)).toBe('Идут автоматические проверки.');
    await settle(60_000);
    expect(api.gateCalls[1]?.fresh).toBe(false);

    await click(root, 'pr-refresh');
    await answerFresh(READY);
    await answerAt(1, CI_RUNNING);
    await answerFresh(READY);
    expect(api.gateCalls.filter((call) => call.fresh)).toHaveLength(1);
    expect(status(root)).toBe('Можно слить.');
  });

  it('two quick clicks: the read the second click started wins, and both clicks send ?fresh=1', async () => {
    const root = await render();
    await answerAt(0, READY);
    await click(root, 'pr-refresh');
    await click(root, 'pr-refresh');
    await answerAt(1, NOT_READY);
    expect(api.gateCalls).toHaveLength(3);
    expect(api.gateCalls.slice(1).every((call) => call.fresh)).toBe(true);
    await answerAt(2, READY);
    expect(status(root)).toBe('Можно слить.');
  });

  it('a read of the previous PR answering after navigation never lands on the next one', async () => {
    const root = await render();
    params.next(convertToParamMap({ number: '8' }));
    await settle();
    await answerAt(
      api.gateCalls.findIndex((call) => call.number === 8),
      READY,
    );
    await answerAt(0, NOT_READY);
    expect(status(root)).toBe('Можно слить.');
    expect(root.querySelector('[data-testid="pr-title"]')?.textContent).toContain('#8');
  });

  it('a failed older read answering while a newer one is on its way is dropped', async () => {
    const root = await render();
    await answerAt(0, READY);
    await click(root, 'pr-refresh');
    await click(root, 'pr-refresh');
    await answerAt(1, 'failed');
    expect(status(root)).toBe('Можно слить.');
    await answerFresh(READY);
    expect(status(root)).toBe('Можно слить.');
    expect(api.gateCalls).toHaveLength(3);
  });

  describe('the author’s summary (#1556 slice 2)', () => {
    const summaryOf = (root: HTMLElement): string =>
      root.querySelector('[data-testid="owner-summary"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    it('reads on load and on «Обновить», never on the CI poll', async () => {
      const root = await render();
      await answerAt(0, CI_RUNNING);
      expect(summaryOf(root)).toContain('Доска открывается быстрее.');
      expect(api.summaryCalls).toEqual([7]);
      await settle(60_000);
      await answerAt(1, CI_RUNNING);
      expect(api.summaryCalls).toEqual([7]);
      api.summaryAnswer = null;
      await click(root, 'pr-refresh');
      await answerFresh(READY);
      expect(api.summaryCalls).toEqual([7, 7]);
      expect(summaryOf(root)).toContain('Автор не описал изменения для вас.');
    });

    it('a failed summary read leaves the card as it is, and a failed gate read leaves the summary', async () => {
      const root = await render();
      await answerAt(0, READY);
      api.summaryAnswer = 'failed';
      await click(root, 'pr-refresh');
      await answerFresh(READY);
      expect(summaryOf(root)).toContain('Не удалось прочитать текст автора.');
      expect(status(root)).toBe('Можно слить.');

      api.summaryAnswer = 'Снова на месте.';
      root.querySelector<HTMLElement>('[data-testid="owner-summary-retry"]')?.focus();
      await click(root, 'owner-summary-retry');
      expect(summaryOf(root)).toContain('Снова на месте.');
      // The button is gone with the failure: the keyboard goes on from the block's heading.
      expect(document.activeElement?.id).toBe('tc-owner-summary-title');
      expect(api.gateCalls.filter((call) => call.fresh)).toHaveLength(1);

      await click(root, 'pr-refresh');
      await answerFresh('failed');
      expect(status(root)).toBe('Не удалось проверить готовность.');
      expect(summaryOf(root)).toContain('Снова на месте.');
    });

    it('a summary of the previous PR never lands on the next one', async () => {
      const root = await render();
      params.next(convertToParamMap({ number: '8' }));
      await settle();
      expect(api.summaryCalls).toEqual([7, 8]);
      expect(summaryOf(root)).toContain('Доска открывается быстрее.');
    });
  });

  it('names the gate’s base, not the mirror’s, once the gate has answered', async () => {
    const root = await render();
    api.prOver = {};
    api.answer(0, { ...READY, base: 'main' });
    await settle();
    expect(root.querySelector('[data-testid="pr-meta"]')?.textContent).toContain('main');
    expect(root.querySelector('[data-testid="pr-meta"]')?.textContent).not.toContain('в dev');
  });

  describe('the verdicts in the developer details', () => {
    const details = (root: HTMLElement): string =>
      root.querySelector('[data-testid="pr-dev-details"]')?.textContent?.replace(/\s+/g, ' ') ?? '';

    it('on the GitHub tracker shows the gate’s verdicts, never «Вердиктов пока нет»', async () => {
      const root = await render();
      await answerAt(0, { ...READY, source: 'github' });
      expect(root.querySelector('[data-testid="gate-verdicts"]')).not.toBeNull();
      expect(root.querySelectorAll('[data-testid="gate-verdict-value"]')).toHaveLength(3);
      expect(root.querySelector('[data-testid="verdict-list"]')).toBeNull();
      expect(details(root)).not.toContain('Вердиктов пока нет');
    });

    it('on the console tracker with no rows says there are none', async () => {
      const root = await render();
      await answerAt(0, { ...READY, source: 'console' });
      expect(root.querySelector('[data-testid="gate-verdicts"]')).toBeNull();
      expect(root.querySelector('[data-testid="verdicts-empty"]')?.textContent).toContain(
        'Вердиктов пока нет',
      );
    });

    it('with the gate unread and no rows says nothing about verdicts', async () => {
      const root = await render();
      await answerAt(0, 'failed');
      expect(root.querySelector('[data-testid="verdict-list"]')).toBeNull();
      expect(root.querySelector('[data-testid="gate-verdicts"]')).toBeNull();
      expect(details(root)).not.toContain('Вердиктов пока нет');
    });
  });
});
