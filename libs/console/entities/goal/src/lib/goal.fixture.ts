// «До цели» (#1324) answers for specs and stories, one per state the UX spec names. Titles are untrusted text in
// production, so a few carry markup and a long line to show they stay literal and clamp.
import type {
  GoalDiscrepancyDto,
  GoalDto,
  GoalEpicDto,
  GoalItemDto,
  GoalNextItemDto,
  GoalSource,
  GoalSourceState,
  GoalWaitingItemDto,
} from '@shared/contracts';

/** The fixtures' repository: `jobItemOf` builds the «Сейчас» links in it. */
export const GOAL_FIXTURE_REPO = 'acme/shop';
const REPO = `https://github.com/${GOAL_FIXTURE_REPO}/issues/`;

function item(number: number, title: string, tracker: 'github' | 'console' = 'github'): GoalItemDto {
  return tracker === 'github'
    ? { number, key: null, title, url: `${REPO}${number}` }
    : { number, key: `TC-${number}`, title, url: null };
}

const OK: Readonly<Record<GoalSource, GoalSourceState>> = {
  sprint: 'ok',
  openItems: 'ok',
  milestones: 'ok',
  blockers: 'ok',
  jobs: 'ok',
};

const EPICS: readonly GoalEpicDto[] = [
  { ...item(301, 'Платежи'), done: 4, total: 9 },
  { ...item(288, 'Онбординг'), done: 0, total: 0 },
  { ...item(270, 'Аналитика'), done: 7, total: 7 },
  { ...item(262, 'Мобильная корзина и повторный заказ из истории покупок'), done: 2, total: 11 },
  { ...item(255, 'Уведомления'), done: 1, total: 3 },
  { ...item(244, 'Поиск по каталогу'), done: 5, total: 6 },
  { ...item(239, 'Тёмная тема'), done: 0, total: 0 },
  { ...item(231, 'Импорт товаров'), done: 3, total: 8 },
];

const OWNER: readonly GoalWaitingItemDto[] = [item(412, 'Выбрать тариф'), item(418, 'Текст письма о заказе')];
const EXTERNAL: readonly GoalWaitingItemDto[] = [item(405, 'Ключ Stripe для боевого режима')];
const DEPENDENCY: readonly GoalWaitingItemDto[] = [
  { ...item(420, 'Экран оплаты'), blocker: item(398, 'API счетов') },
  { ...item(431, 'Письмо об оплате'), blocker: item(420, 'Экран оплаты') },
];

const NEXT: readonly GoalNextItemDto[] = [
  { ...item(433, 'Падает вход через Apple ID'), reason: 'urgent' },
  { ...item(415, 'Фильтр по цене'), reason: 'rework' },
  { ...item(422, 'Экспорт заказов в CSV'), reason: 'planned' },
  { ...item(424, 'Импорт CSV'), reason: 'planned' },
  { ...item(427, 'Подсказки в поиске'), reason: 'planned' },
];

const MISMATCHES: readonly GoalDiscrepancyDto[] = [
  { rule: 'design-approved-awaiting', item: item(409, 'Тёмная тема'), sprint: null },
  {
    rule: 'closed-sprint-open',
    item: null,
    sprint: {
      number: 6,
      title: 'Sprint 06 — Каталог',
      open: 3,
      url: 'https://github.com/acme/shop/milestone/6',
    },
  },
  { rule: 'epic-unlinked', item: item(288, 'Онбординг'), sprint: null },
  { rule: 'epic-unlinked', item: item(239, 'Тёмная тема'), sprint: null },
];

/** Every block with data, every source read in full. */
export const fullGoal: GoalDto = {
  readAt: '2026-12-10T11:32:00Z',
  sources: OK,
  sprint: {
    number: 7,
    title: 'Sprint 07 — Онбординг',
    dueOn: '2026-12-18',
    planned: 20,
    shipped: 12,
    complete: true,
  },
  epics: { items: EPICS, complete: true },
  inTheWay: {
    owner: { count: 2, complete: true, items: OWNER },
    external: { count: 1, complete: true, items: EXTERNAL },
    dependency: { count: 2, complete: true, items: DEPENDENCY },
  },
  now: {
    run: { since: '2026-12-10T11:02:00Z', steps: 3 },
    jobs: [
      { role: 'dev', kind: 'task', state: 'running', item: 420 },
      { role: 'qa', kind: 'review', state: 'queued', item: 415 },
      { role: 'ui-designer', kind: 'design-revision', state: 'running', item: null },
    ],
    complete: true,
  },
  next: { items: NEXT, mode: 'normal', complete: true },
  discrepancies: { total: 4, complete: true, items: MISMATCHES },
};

/** No open sprint: the goal falls back to the epics; the rest still shows, «Дальше» lists urgent and rework only. */
export const noSprintGoal: GoalDto = {
  ...fullGoal,
  sprint: null,
  now: { run: null, jobs: [{ role: 'dev', kind: 'task', state: 'running', item: 433 }], complete: true },
  next: { items: NEXT.slice(0, 2), mode: 'normal', complete: true },
};

/** Partly read: the blocker cap was hit and the jobs read failed; the counts stay honest. */
export const partialGoal: GoalDto = {
  ...fullGoal,
  sources: { ...OK, blockers: 'truncated', jobs: 'failed' },
  inTheWay: {
    ...fullGoal.inTheWay,
    dependency: {
      count: 14,
      complete: true,
      items: [
        { ...item(420, 'Экран оплаты'), blocker: item(398, 'API счетов') },
        { ...item(431, 'Письмо об оплате'), blocker: 'unread' },
        { ...item(436, 'Возврат денег <b>частично</b>'), blocker: 'unread' },
      ],
    },
  },
  now: { run: null, jobs: [], complete: false },
  discrepancies: { total: 0, complete: false, items: [] },
};

/** Not read: the open items failed and the sprint was truncated, so no number stands for a total. */
export const unreadGoal: GoalDto = {
  ...fullGoal,
  sources: { ...OK, sprint: 'truncated', openItems: 'failed', blockers: 'failed' },
  sprint: {
    number: 7,
    title: 'Sprint 07 — Онбординг',
    dueOn: '2026-12-18',
    planned: 300,
    shipped: 0,
    complete: false,
  },
  epics: { items: [], complete: false },
  inTheWay: {
    owner: { count: 0, complete: false, items: [] },
    external: { count: 0, complete: false, items: [] },
    dependency: { count: 0, complete: false, items: [] },
  },
  next: { items: [], mode: 'normal', complete: false },
  discrepancies: { total: 1, complete: false, items: [MISMATCHES[1] as GoalDiscrepancyDto] },
};

/** Nothing in the way, the day before the demo, in the freeze window; no mismatches on a full read. */
export const clearGoal: GoalDto = {
  ...fullGoal,
  sprint: { ...(fullGoal.sprint as NonNullable<GoalDto['sprint']>), dueOn: '2026-12-11', shipped: 19 },
  inTheWay: {
    owner: { count: 0, complete: true, items: [] },
    external: { count: 0, complete: true, items: [] },
    dependency: { count: 0, complete: true, items: [] },
  },
  next: { items: NEXT.slice(0, 1), mode: 'freeze', complete: true },
  discrepancies: { total: 0, complete: true, items: [] },
};

const LONG_TITLES = [
  'Выбрать тариф',
  'Текст письма о заказе',
  'Согласовать логотип',
  'Ответить про домен',
  'Цены для опта',
  'Политика возвратов',
  'Подпись в письмах',
  'Список стран доставки',
  'Порог бесплатной доставки',
];

/** A long project: «Показать все» on epics and groups, the DTO caps (20 of 31, 30 of 42). */
export const longGoal: GoalDto = {
  ...fullGoal,
  epics: {
    items: [
      ...EPICS,
      { ...item(226, 'Отзывы'), done: 1, total: 4 },
      { ...item(219, 'Купоны'), done: 0, total: 5 },
      { ...item(214, 'Склады'), done: 2, total: 2 },
      { ...item(208, 'Доступность'), done: 6, total: 10 },
    ],
    complete: true,
  },
  inTheWay: {
    owner: {
      count: 31,
      complete: true,
      items: Array.from({ length: 20 }, (_, i) =>
        item(440 + i, LONG_TITLES[i % LONG_TITLES.length] as string),
      ),
    },
    external: { count: 0, complete: true, items: [] },
    dependency: fullGoal.inTheWay.dependency,
  },
  discrepancies: {
    total: 42,
    complete: true,
    items: Array.from({ length: 30 }, (_, i): GoalDiscrepancyDto => {
      const rules = ['owner-no-question', 'in-progress-idle', 'epic-unlinked', 'blocked-no-reason'] as const;
      return {
        rule: rules[i % rules.length] as GoalDiscrepancyDto['rule'],
        item: item(500 + i, `Задача ${500 + i}`),
        sprint: null,
      };
    }),
  },
};

/** The console tracker (no GitHub): `TC-` keys, in-app links, no cache footer; epics have no links before slice 3. */
export const consoleTrackerGoal: GoalDto = {
  ...fullGoal,
  epics: {
    items: [
      { ...item(31, 'Платежи', 'console'), done: 0, total: 0 },
      { ...item(28, 'Онбординг', 'console'), done: 0, total: 0 },
    ],
    complete: true,
  },
  inTheWay: {
    owner: { count: 1, complete: true, items: [item(42, 'Выбрать тариф', 'console')] },
    external: { count: 0, complete: true, items: [] },
    dependency: { count: 0, complete: true, items: [] },
  },
  next: {
    items: [
      { ...item(44, 'Падает вход', 'console'), reason: 'urgent' },
      { ...item(45, 'Фильтр', 'console'), reason: 'planned' },
    ],
    mode: 'normal',
    complete: true,
  },
  discrepancies: {
    total: 1,
    complete: true,
    items: [{ rule: 'epic-unlinked', item: item(31, 'Платежи', 'console'), sprint: null }],
  },
};
