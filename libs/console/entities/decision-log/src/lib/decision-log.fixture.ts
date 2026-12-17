import type { DecisionLogEntryDto } from '@shared/contracts';

/**
 * Decision-log entries for stories and specs (#1327 S3): one per shape the screen draws. `decidedAt` is fixed so
 * the day headings are stable; a case that needs «Сегодня» passes its own.
 */
export function decisionEntryFixture(overrides: Partial<DecisionLogEntryDto> = {}): DecisionLogEntryDto {
  return {
    id: 1,
    project: { slug: 'tc', displayName: 'Team Console' },
    item: { number: 1323, key: 'TC-1323', title: 'Где хранить превью дизайнов', url: null },
    epic: { number: 1300 },
    kind: 'scope',
    categories: ['scope'],
    command: 'approve',
    form: 'decision',
    ownerSaid: 'Берём R2: дешевле и уже подключён.',
    text: '',
    textTruncated: false,
    questions: [
      {
        number: 1,
        text: 'Какое хранилище берём для превью?',
        options: [
          { letter: 'a', text: 'Cloudflare R2' },
          { letter: 'b', text: 'Свой SeaweedFS' },
          { letter: 'c', text: 'GitHub Releases' },
          { letter: 'd', text: 'Не храним, рендерим на лету' },
        ],
        recommended: 'a',
        chosen: 'a',
      },
      {
        number: 2,
        text: 'Сколько дней храним?',
        options: [
          { letter: 'a', text: '30 дней' },
          { letter: 'b', text: '90 дней' },
        ],
        recommended: 'a',
        chosen: 'b',
      },
    ],
    revision: null,
    decidedBy: { kind: 'owner', login: 'acme-owner', provenance: 'verified' },
    decidedAt: '2026-12-09T11:32:00.000Z',
    via: 'web',
    channel: 'team console',
    imported: false,
    sourceUrl: 'https://github.com/acme/tc/issues/1323#issuecomment-1',
    supersededBy: [],
    supersedes: [],
    supersededByHidden: false,
    editedAfter: null,
    ...overrides,
  };
}

/** A plain approve typed on GitHub: no questions, no note. */
export const PLAIN_DECISION = decisionEntryFixture({
  id: 2,
  item: { number: 412, key: null, title: 'Release 0.12', url: 'https://github.com/acme/tc/issues/412' },
  form: 'plain',
  command: 'go',
  questions: null,
  ownerSaid: 'go',
  via: 'github',
  channel: null,
});

/** An imported head-only hub answer: words, a note, the «импорт» marks; its writer bound no user. */
export const IMPORTED_DECISION = decisionEntryFixture({
  id: 3,
  item: { number: 780, key: null, title: '', url: null },
  form: 'head-only',
  command: 'reject',
  questions: null,
  ownerSaid: 'Не сейчас',
  text: 'Вернёмся после демо. Токен [redacted:github-token] не нужен.',
  via: 'import',
  channel: 'hub chat',
  imported: true,
  decidedBy: { kind: 'owner', login: 'acme-owner', provenance: 'unverified' },
  sourceUrl: null,
  kind: null,
  categories: [],
});

/** Words with HTML and markdown, which must render as text. */
export const MARKUP_DECISION = decisionEntryFixture({
  id: 4,
  questions: null,
  form: 'legacy',
  ownerSaid: '<b>x</b> **bold** [link](https://example.com)',
});

/** An earlier decision replaced by a later one. */
export const REPLACED_DECISION = decisionEntryFixture({
  id: 5,
  questions: null,
  form: 'plain',
  supersededBy: [
    { id: 1, decidedAt: '2026-12-11T09:00:00.000Z', ownerSaid: 'Перенесли в R2, S3 больше не нужен' },
  ],
});

/** The later side of a «Заменено» pair: «Заменяет решение от …». */
export const REPLACING_DECISION = decisionEntryFixture({
  id: 6,
  decidedAt: '2026-12-11T09:00:00.000Z',
  supersedes: [{ id: 5, decidedAt: '2026-12-03T10:05:00.000Z', ownerSaid: 'Берём S3' }],
});

/** A member's view of an entry replaced by a later one hidden from them (TD4): the mark, no link. */
export const REPLACED_HIDDEN_DECISION = decisionEntryFixture({
  id: 7,
  questions: null,
  ownerSaid: 'Берём S3, потом посмотрим',
  supersededByHidden: true,
});

/** #1445: a GitHub entry whose comment was edited after the decision was recorded; the words stay as first written. */
export const EDITED_DECISION = decisionEntryFixture({
  id: 8,
  via: 'github',
  questions: null,
  ownerSaid: '/approve — берём R2',
  sourceUrl: 'https://github.com/acme/tc/issues/1323#issuecomment-2',
  editedAfter: '2026-12-03T09:15:00.000Z',
});
