import { describe, expect, it } from 'vitest';
import {
  DECISION_LOG_PAGE_MAX,
  checkDecisionLogQuery,
  checkSupersedeDecisionInput,
  decisionLogCursorOf,
  decisionLogCursorText,
  isDecisionLogEntryDto,
  isDecisionLogEpicsDto,
  isDecisionLogLinkDto,
  isDecisionLogListDto,
  type DecisionLogEntryDto,
} from './decision-log';

const check = (query: string) => checkDecisionLogQuery(new URLSearchParams(query));

function refusedField(query: string): string | null {
  const result = check(query);
  return result.ok ? null : result.field;
}

describe('checkDecisionLogQuery', () => {
  it('reads an empty query as the first page of everything', () => {
    expect(check('')).toEqual({
      ok: true,
      value: {
        project: null,
        epic: null,
        item: null,
        kind: null,
        q: null,
        after: null,
        before: null,
        focus: null,
        limit: DECISION_LOG_PAGE_MAX,
      },
    });
  });

  it('reads every filter, trims the search and parses the cursor', () => {
    expect(
      check('project=tc&epic=12&item=7&kind=scope&q=%20хранилище%20&after=2026-12-01T10:00:00Z/42&limit=5'),
    ).toEqual({
      ok: true,
      value: {
        project: 'tc',
        epic: 12,
        item: 7,
        kind: 'scope',
        q: 'хранилище',
        after: { decidedAt: '2026-12-01T10:00:00Z', id: 42 },
        before: null,
        focus: null,
        limit: 5,
      },
    });
  });

  it('reads «Без эпика» with or without a project, and a focus with a limit', () => {
    const none = check('epic=none');
    expect(none.ok && none.value.epic).toBe('none');
    const focus = check('focus=42&limit=10');
    expect(focus.ok && focus.value.focus).toBe(42);
  });

  it('reads the kindless filter and a before cursor (#1445)', () => {
    const none = check('kind=none');
    expect(none.ok && none.value.kind).toBe('none');
    const before = check('before=2026-12-01T10:00:00.000Z/42&limit=5');
    expect(before.ok && before.value.before).toEqual({ decidedAt: '2026-12-01T10:00:00.000Z', id: 42 });
  });

  it('treats a blank search as no search', () => {
    const result = check('q=%20%20');
    expect(result.ok && result.value.q).toBeNull();
  });

  it.each([
    ['foo=1', 'foo'],
    ['kind=scope&kind=design', 'kind'],
    ['project=Not_A_Slug', 'project'],
    ['epic=3', 'epic'],
    ['project=tc&epic=0', 'epic'],
    ['project=tc&epic=1.5', 'epic'],
    ['project=tc&epic=-1', 'epic'],
    ['project=tc&epic=99999999999', 'epic'],
    ['epic=None', 'epic'],
    ['item=7', 'item'],
    ['project=tc&item=0', 'item'],
    ['focus=0', 'focus'],
    ['focus=4&q=x', 'q'],
    ['project=tc&focus=4', 'project'],
    ['focus=4&after=2026-12-01T10:00:00Z/42', 'after'],
    ['kind=budget', 'kind'],
    ['kind=SCOPE', 'kind'],
    [`q=${'a'.repeat(201)}`, 'q'],
    ['after=42', 'after'],
    ['after=yesterday/42', 'after'],
    ['after=2026-12-01T10:00:00Z/0', 'after'],
    ['after=2026-12-01T10:00:00%2B02:00/4', 'after'],
    ['limit=0', 'limit'],
    ['limit=51', 'limit'],
    ['limit=ten', 'limit'],
    ['kind=None', 'kind'],
    ['before=42', 'before'],
    ['after=2026-12-01T10:00:00Z/42&before=2026-12-02T10:00:00Z/43', 'before'],
    ['focus=4&before=2026-12-01T10:00:00Z/42', 'before'],
  ])('refuses %s on %s', (query, field) => {
    expect(refusedField(query)).toBe(field);
  });

  it('counts the search bound in code points, not UTF-16 units', () => {
    expect(refusedField(`q=${encodeURIComponent('😀'.repeat(200))}`)).toBeNull();
  });
});

describe('the cursor', () => {
  it('round-trips through its text', () => {
    const cursor = { decidedAt: '2026-12-01T10:00:00.000Z', id: 7 };
    expect(decisionLogCursorOf(decisionLogCursorText(cursor))).toEqual(cursor);
  });

  it('refuses a cursor with no id or no instant', () => {
    expect(decisionLogCursorOf('2026-12-01T10:00:00.000Z')).toBeNull();
    expect(decisionLogCursorOf('/7')).toBeNull();
  });
});

const ENTRY: DecisionLogEntryDto = {
  id: 1,
  project: { slug: 'tc', displayName: 'Team console' },
  item: { number: 7, key: null, title: 'Storage', url: 'https://github.com/acme/tc/issues/7' },
  epic: null,
  kind: 'scope',
  categories: ['scope'],
  command: 'approve',
  form: 'plain',
  ownerSaid: 'Берём R2',
  text: '',
  textTruncated: false,
  questions: null,
  revision: null,
  decidedBy: { kind: 'owner', login: 'acme-owner', provenance: 'verified' },
  decidedAt: '2026-12-01T10:00:00Z',
  via: 'github',
  channel: null,
  imported: false,
  sourceUrl: 'https://github.com/acme/tc/issues/7#issuecomment-1',
  supersededBy: [],
  supersedes: [{ id: 2, decidedAt: '2026-11-01T10:00:00Z', ownerSaid: 'Берём S3' }],
  supersededByHidden: false,
  editedAfter: null,
};

describe('the DTO guards', () => {
  it('accept an entry and a page', () => {
    expect(isDecisionLogEntryDto(ENTRY)).toBe(true);
    expect(
      isDecisionLogListDto({
        decisions: [ENTRY],
        next: '2026-12-01T10:00:00Z/1',
        prev: '2026-12-02T10:00:00Z/4',
        total: 3,
      }),
    ).toBe(true);
    expect(isDecisionLogListDto({ decisions: [], next: null, prev: null, total: 0 })).toBe(true);
    expect(isDecisionLogEntryDto({ ...ENTRY, editedAfter: '2026-12-02T10:00:00.000Z' })).toBe(true);
    // #1553 slice 4: given in the PM chat, with the owner message that authorised it.
    expect(
      isDecisionLogEntryDto({ ...ENTRY, channel: 'chat', chatMessageId: '01M6YSNJ0000000000000CHAT1' }),
    ).toBe(true);
    expect(isDecisionLogEntryDto({ ...ENTRY, channel: 'phone' })).toBe(false);
  });

  it('refuse an entry without provenance, with an unknown kind, or a page with a malformed cursor', () => {
    expect(isDecisionLogEntryDto({ ...ENTRY, decidedBy: { kind: 'owner', login: 'acme-owner' } })).toBe(
      false,
    );
    expect(isDecisionLogEntryDto({ ...ENTRY, kind: 'budget' })).toBe(false);
    expect(isDecisionLogListDto({ decisions: [ENTRY], next: 'later', prev: null, total: 1 })).toBe(false);
    expect(isDecisionLogListDto({ decisions: [ENTRY], next: null, prev: null })).toBe(false);
    expect(isDecisionLogListDto({ decisions: [ENTRY], next: null, total: 1 })).toBe(false);
    expect(isDecisionLogListDto({ decisions: [ENTRY], next: null, prev: 'earlier', total: 1 })).toBe(false);
  });

  it('refuse a link ref without the words of the other entry (#1441)', () => {
    expect(
      isDecisionLogEntryDto({ ...ENTRY, supersedes: [{ id: 2, decidedAt: '2026-11-01T10:00:00Z' }] }),
    ).toBe(false);
  });

  it('refuse an entry without the hidden-replacement flag (#1327 TD4)', () => {
    const { supersededByHidden: _hidden, ...without } = ENTRY;
    expect(isDecisionLogEntryDto(without)).toBe(false);
    expect(isDecisionLogEntryDto({ ...ENTRY, supersededByHidden: 'yes' })).toBe(false);
  });

  it('refuse an entry without the edited marker, or with one that is no instant (#1445)', () => {
    const { editedAfter: _edited, ...without } = ENTRY;
    expect(isDecisionLogEntryDto(without)).toBe(false);
    expect(isDecisionLogEntryDto({ ...ENTRY, editedAfter: 'yesterday' })).toBe(false);
  });

  it('accept a link and refuse one without its time', () => {
    const link = { id: 1, decisionId: 2, supersededBy: 3, reason: '', linkedAt: '2026-12-11T10:00:00.000Z' };
    expect(isDecisionLogLinkDto(link)).toBe(true);
    expect(isDecisionLogLinkDto({ ...link, linkedAt: null })).toBe(false);
  });
});

describe('checkSupersedeDecisionInput', () => {
  it('takes a later entry id and a trimmed reason, empty by default', () => {
    expect(checkSupersedeDecisionInput({ supersededBy: 12 })).toEqual({
      ok: true,
      value: { supersededBy: 12, reason: '' },
    });
    expect(checkSupersedeDecisionInput({ supersededBy: 12, reason: '  Новое решение ' })).toEqual({
      ok: true,
      value: { supersededBy: 12, reason: 'Новое решение' },
    });
  });

  it.each([
    [null, 'body'],
    [[], 'body'],
    [{}, 'supersededBy'],
    [{ supersededBy: 0 }, 'supersededBy'],
    [{ supersededBy: 1.5 }, 'supersededBy'],
    [{ supersededBy: '12' }, 'supersededBy'],
    [{ supersededBy: 12, reason: 7 }, 'reason'],
    [{ supersededBy: 12, reason: 'я'.repeat(501) }, 'reason'],
    [{ supersededBy: 12, decisionId: 3 }, 'decisionId'],
  ])('refuses %j naming %s', (body, field) => {
    const result = checkSupersedeDecisionInput(body);
    expect(result.ok ? null : result.field).toBe(field);
  });
});

describe('isDecisionLogEpicsDto (#1445)', () => {
  const valid = {
    projects: [
      {
        project: 'acme',
        epics: [
          { number: 40, key: 'TC-40', title: 'Хранилище' },
          { number: 50, key: null, title: null },
        ],
      },
    ],
    truncated: false,
  };

  it('accepts epics grouped by project, named or not', () => {
    expect(isDecisionLogEpicsDto(valid)).toBe(true);
    expect(isDecisionLogEpicsDto({ projects: [], truncated: true })).toBe(true);
  });

  it.each([
    ['no truncated flag', { projects: [] }],
    ['a project that is no slug', { projects: [{ project: 'Not A Slug', epics: [] }], truncated: false }],
    [
      'epic number zero',
      { projects: [{ project: 'acme', epics: [{ number: 0, key: null, title: null }] }], truncated: false },
    ],
    [
      'a missing title member',
      { projects: [{ project: 'acme', epics: [{ number: 4, key: null }] }], truncated: false },
    ],
    [
      'a numeric key',
      { projects: [{ project: 'acme', epics: [{ number: 4, key: 4, title: null }] }], truncated: false },
    ],
  ])('refuses %s', (_name, value) => {
    expect(isDecisionLogEpicsDto(value)).toBe(false);
  });
});
