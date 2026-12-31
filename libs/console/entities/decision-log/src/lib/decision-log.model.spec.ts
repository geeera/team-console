import { HttpErrorResponse } from '@angular/common/http';
import { UnexpectedDecisionLogResponse } from './decision-log.api';
import { decisionEntryFixture, IMPORTED_DECISION } from './decision-log.fixture';
import {
  commandKeyOf,
  compactQuestionsOf,
  dayHeadingOf,
  decisionApiParamsOf,
  decisionDayGroupsOf,
  decisionFiltersOf,
  decisionLineOf,
  decisionLogFailureOf,
  decisionNoteOf,
  decisionQueryParamsOf,
  hasDecisionFilters,
  isQueryTooLong,
  isSuperseded,
  NO_DECISION_FILTERS,
  searchTermsOf,
  showsOptionsOpen,
  textSegmentsOf,
  viaKeyOf,
  withoutRefusedFilter,
  withSupersedeLink,
  type DecisionLogFailure,
} from './decision-log.model';

const paramsOf = (query: string) => new URLSearchParams(query);

describe('decisionFiltersOf', () => {
  it('reads every filter from the URL', () => {
    expect(decisionFiltersOf(paramsOf('q=r2&project=tc&epic=40&kind=design&item=12'))).toEqual({
      q: 'r2',
      project: 'tc',
      epic: 40,
      kind: 'design',
      item: 12,
    });
  });

  it('ignores unknown values instead of failing, and an epic number or item without a project', () => {
    expect(decisionFiltersOf(paramsOf('project=Not_A_Slug&epic=40&kind=budget&item=x'))).toEqual(
      NO_DECISION_FILTERS,
    );
    expect(decisionFiltersOf(paramsOf('epic=none')).epic).toBe('none');
  });

  it("reads the owner's «Без вида» as kind none (#1445)", () => {
    const filters = decisionFiltersOf(paramsOf('kind=none'));
    expect(filters.kind).toBe('none');
    expect(decisionApiParamsOf(filters)).toEqual({ kind: 'none' });
    expect(decisionQueryParamsOf(filters)['kind']).toBe('none');
  });

  it('round-trips through the router params and clears a focus', () => {
    const filters = decisionFiltersOf(paramsOf('q=r2&project=tc&epic=none'));
    expect(decisionQueryParamsOf(filters)).toEqual({
      q: 'r2',
      project: 'tc',
      epic: 'none',
      kind: null,
      item: null,
      focus: null,
    });
  });
});

describe('decisionApiParamsOf', () => {
  it('sends a search only from two characters, trimmed', () => {
    expect(decisionApiParamsOf({ ...NO_DECISION_FILTERS, q: ' r ' })).toEqual({});
    expect(decisionApiParamsOf({ ...NO_DECISION_FILTERS, q: ' r2 ' })).toEqual({ q: 'r2' });
    expect(hasDecisionFilters({ ...NO_DECISION_FILTERS, q: 'r' })).toBe(false);
  });

  it('sends a focus alone, and the cursor with the filters', () => {
    const filters = decisionFiltersOf(paramsOf('project=tc&kind=scope'));
    expect(decisionApiParamsOf(filters, { focus: 7 })).toEqual({ focus: '7' });
    expect(decisionApiParamsOf(filters, { after: '2026-12-01T10:00:00Z/4' })).toEqual({
      project: 'tc',
      kind: 'scope',
      after: '2026-12-01T10:00:00Z/4',
    });
    expect(decisionApiParamsOf(filters, { before: '2026-12-09T10:00:00Z/9' })).toEqual({
      project: 'tc',
      kind: 'scope',
      before: '2026-12-09T10:00:00Z/9',
    });
  });
});

describe('textSegmentsOf', () => {
  it('keeps markup as text and cuts a redaction into its own segment', () => {
    expect(textSegmentsOf('<b>x</b> [redacted:github-token] end')).toEqual([
      { text: '<b>x</b> ', kind: 'plain' },
      { text: '[redacted:github-token]', kind: 'redacted' },
      { text: ' end', kind: 'plain' },
    ]);
  });

  it('marks word forms of the search, never inside a redaction', () => {
    const terms = searchTermsOf('хранилище github');
    const segments = textSegmentsOf('Хранилища [redacted:github-token] и GitHub', terms);
    expect(segments.filter((segment) => segment.kind === 'hit').map((segment) => segment.text)).toEqual([
      'Хранилища',
      'GitHub',
    ]);
    expect(segments.find((segment) => segment.kind === 'redacted')?.text).toBe('[redacted:github-token]');
  });

  it('keeps a redaction with an empty kind a redaction, never plain text (#1445)', () => {
    expect(textSegmentsOf('token [redacted:] here')).toEqual([
      { text: 'token ', kind: 'plain' },
      { text: '[redacted:]', kind: 'redacted' },
      { text: ' here', kind: 'plain' },
    ]);
  });

  it('marks nothing for a one-character search', () => {
    expect(searchTermsOf('r')).toEqual([]);
  });
});

describe('the decision line and questions', () => {
  it('says «как рекомендовано», or which question changed', () => {
    const questions = decisionEntryFixture().questions ?? [];
    expect(decisionLineOf(null)).toBeNull();
    expect(decisionLineOf(questions.slice(0, 1))?.key).toBe('answer.decision.receipt.recommended');
    expect(decisionLineOf(questions)).toEqual({
      key: 'answer.decision.receipt.changedOne',
      params: { n: 2, letter: 'b' },
    });
    expect(decisionLineOf(questions.map((question) => ({ ...question, chosen: 'b' })))).toEqual({
      key: 'answer.decision.receipt.changedMany',
      params: { n: 2 },
    });
  });

  it('names the chosen option and the recommended one when they differ', () => {
    const [first, second] = compactQuestionsOf(decisionEntryFixture().questions ?? []);
    expect(first).toMatchObject({ chosenText: 'Cloudflare R2', asRecommended: true });
    expect(second).toMatchObject({ chosenLetter: 'b', chosenText: '90 дней', asRecommended: false });
  });

  it('shows one question with up to three options open', () => {
    const [first] = decisionEntryFixture().questions ?? [];
    expect(
      first === undefined ? false : showsOptionsOpen([{ ...first, options: first.options.slice(0, 3) }]),
    ).toBe(true);
    expect(showsOptionsOpen(decisionEntryFixture().questions ?? [])).toBe(false);
  });

  it('shows a note only when it adds to the words', () => {
    expect(decisionNoteOf(IMPORTED_DECISION)).toContain('Вернёмся после демо');
    expect(decisionNoteOf({ ownerSaid: 'Да', text: 'Да' })).toBeNull();
  });
});

describe('where and when', () => {
  it('says an import, the hub chat or the channel the decision came by', () => {
    expect(viaKeyOf(IMPORTED_DECISION)).toBe('decisions.via.import');
    expect(viaKeyOf({ via: 'web', channel: 'hub chat', imported: false })).toBe('decisions.via.hub');
    expect(viaKeyOf({ via: 'push', channel: 'team console', imported: false })).toBe('decisions.via.push');
    expect(viaKeyOf({ via: 'web', channel: 'chat', imported: false })).toBe('decisions.via.chat');
  });

  it('groups by local day and heads them today, yesterday or a date with its year', () => {
    const now = new Date(2026, 11, 11, 15, 0);
    const groups = decisionDayGroupsOf([
      decisionEntryFixture({ id: 3, decidedAt: new Date(2026, 11, 11, 9, 0).toISOString() }),
      decisionEntryFixture({ id: 2, decidedAt: new Date(2026, 11, 11, 8, 0).toISOString() }),
      decisionEntryFixture({ id: 1, decidedAt: new Date(2026, 11, 10, 8, 0).toISOString() }),
    ]);
    expect(groups.map((group) => group.entries.map((entry) => entry.id))).toEqual([[3, 2], [1]]);
    expect(dayHeadingOf('2026-12-11', now)).toEqual({ kind: 'today' });
    expect(dayHeadingOf('2026-12-10', now)).toEqual({ kind: 'yesterday' });
    expect(dayHeadingOf('2025-11-28', now)).toEqual({ kind: 'date', withYear: true });
  });
});

describe('decisionLogFailureOf', () => {
  it('maps the statuses the screen tells apart', () => {
    expect(decisionLogFailureOf(new HttpErrorResponse({ status: 403 })).kind).toBe('forbidden');
    expect(decisionLogFailureOf(new HttpErrorResponse({ status: 0 })).kind).toBe('offline');
    expect(decisionLogFailureOf(new HttpErrorResponse({ status: 503 })).kind).toBe('error');
    expect(decisionLogFailureOf(new UnexpectedDecisionLogResponse('/x')).kind).toBe('error');
  });
});

describe('isQueryTooLong', () => {
  it('is a 422 query-invalid on q only', () => {
    const failure = (field: string | null): DecisionLogFailure => ({
      kind: 'invalid',
      slug: 'query-invalid',
      field,
    });
    expect(isQueryTooLong(failure('q'))).toBe(true);
    expect(isQueryTooLong(failure('kind'))).toBe(false);
    expect(isQueryTooLong({ kind: 'error', slug: null, field: 'q' })).toBe(false);
    expect(isQueryTooLong(null)).toBe(false);
  });
});

describe('withoutRefusedFilter', () => {
  const failure = (kind: DecisionLogFailure['kind'], slug: string | null, field: string | null = null) => ({
    kind,
    slug,
    field,
  });
  const filters = {
    ...NO_DECISION_FILTERS,
    project: 'tc',
    epic: 'none' as const,
    item: 4,
    kind: 'money' as const,
  };

  it('drops the kind on 403 account-owner-only', () => {
    expect(withoutRefusedFilter(filters, failure('forbidden', 'account-owner-only'))).toEqual({
      ...filters,
      kind: null,
    });
  });

  it('drops the project and the item on 404 project-not-found, keeping «Без эпика»', () => {
    expect(withoutRefusedFilter(filters, failure('not-found', 'project-not-found'))).toEqual({
      ...filters,
      project: null,
      item: null,
    });
  });

  it('drops the field a 422 names', () => {
    expect(withoutRefusedFilter(filters, failure('invalid', 'query-invalid', 'item'))?.item).toBeNull();
    expect(withoutRefusedFilter(filters, failure('invalid', 'query-invalid', 'q'))).toBeNull();
  });

  it('answers null for a failure that is not about a filter', () => {
    expect(withoutRefusedFilter(NO_DECISION_FILTERS, failure('forbidden', 'account-owner-only'))).toBeNull();
    expect(withoutRefusedFilter(filters, failure('offline', null))).toBeNull();
    expect(withoutRefusedFilter(filters, failure('not-found', 'decision-not-found'))).toBeNull();
  });
});

describe('the «Заменено» helpers', () => {
  it('says approve as «Одобрено» in the log, other commands with the receipt’s words', () => {
    expect(commandKeyOf({ command: 'approve' })).toBe('decisions.command.approve');
    expect(commandKeyOf({ command: 'go' })).toBe('answer.receipt.status.go');
  });

  it('counts a hidden replacement as replaced', () => {
    expect(isSuperseded({ supersededBy: [], supersededByHidden: true })).toBe(true);
    expect(isSuperseded({ supersededBy: [], supersededByHidden: false })).toBe(false);
  });

  it('adds a link to its two entries only', () => {
    const link = {
      earlier: { id: 1, decidedAt: '2026-12-01T10:00:00.000Z', ownerSaid: 'Берём D1' },
      later: { id: 2, decidedAt: '2026-12-02T10:00:00.000Z', ownerSaid: 'Переходим на R2' },
    };
    const other = decisionEntryFixture({ id: 3 });
    expect(withSupersedeLink(other, link)).toBe(other);
    expect(withSupersedeLink(decisionEntryFixture({ id: 1 }), link).supersededBy).toEqual([link.later]);
    expect(withSupersedeLink(decisionEntryFixture({ id: 2 }), link).supersedes).toEqual([link.earlier]);
  });
});
