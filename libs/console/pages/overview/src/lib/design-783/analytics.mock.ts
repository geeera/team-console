// Mock data for the #783 analytics prototype. Deterministic (seeded), shaped like the read model the metrics spec on
// #783 proposes: items with their lead-time stages and PR rounds, spend per project × day × family × model, the queue
// per day and runner load. Day 0 is 2026-12-03 (the day of the design); negative days are the past.

export type Family = 'build' | 'check' | 'plan' | 'other';
export type ModelKey = 'fable' | 'opus' | 'sonnet' | 'haiku';
export type ItemKind = 'feature' | 'bug' | 'chore' | 'finding';
export type Tier = 'light' | 'standard' | 'heavy';
export type GateRole = 'qa' | 'reviewer' | 'security';
export type Tracker = 'console' | 'github';
export type AccessSource = 'api_key' | 'subscription';

export const FAMILIES: readonly Family[] = ['build', 'check', 'plan', 'other'];
export const MODEL_KEYS: readonly ModelKey[] = ['opus', 'sonnet', 'haiku', 'fable'];
export const MODEL_NAMES: Readonly<Record<ModelKey, string>> = {
  fable: 'Fable 5.1',
  opus: 'Opus 5.5',
  sonnet: 'Sonnet 5',
  haiku: 'Haiku 4.5',
};

export const TODAY_ISO = '2026-12-03';
/** Sprint 24 began on day −9 (Tue 24 Nov); sprints are 14 days. */
export const CURRENT_SPRINT = 24;
export const SPRINT_DAYS = 14;
export const CURRENT_SPRINT_START = -9;
/** History begins here; the quality metrics start when verdict rows began (#1102). */
export const HISTORY_START = -179;
export const VERDICTS_START = -150;

export interface ProjectMock {
  readonly slug: string;
  readonly name: string;
  readonly key: string;
  readonly tracker: Tracker;
  readonly access: AccessSource;
}

export const PROJECTS: readonly ProjectMock[] = [
  { slug: 'team-console', name: 'Team Console', key: 'TC', tracker: 'console', access: 'api_key' },
  { slug: 'atlas-web', name: 'Atlas', key: 'AT', tracker: 'console', access: 'subscription' },
  { slug: 'ledger-api', name: 'Ledger API', key: 'LG', tracker: 'github', access: 'api_key' },
];

export interface ItemMock {
  readonly project: string;
  readonly number: number;
  readonly title: string;
  readonly kind: ItemKind;
  readonly tier: Tier;
  /** Day the PR was merged (and the item went done). */
  readonly mergedDay: number;
  /** Hours from approved to in-progress, in-progress to PR opened, PR opened to merged. */
  readonly waitH: number;
  readonly buildH: number;
  readonly reviewH: number;
  readonly pr: number;
  /** Review rounds that ended in changes-requested before the merge (0 = merged as first reviewed). */
  readonly rounds: number;
  readonly firstQaApproved: boolean;
  readonly changesBy: readonly GateRole[];
  readonly costUsd: number;
  /** Developer model the item ran on. */
  readonly devModel: ModelKey;
}

export interface SpendMock {
  readonly project: string;
  readonly day: number;
  readonly family: Family;
  readonly model: ModelKey;
  readonly usd: number;
  readonly jobs: number;
}

export interface QueueDayMock {
  readonly project: string;
  readonly day: number;
  readonly medianMin: number;
  readonly p90Min: number;
  readonly jobs: number;
  readonly finished: number;
  readonly failed: number;
  readonly lost: number;
  readonly cancelled: number;
}

export interface RunnerMock {
  readonly id: string;
  readonly name: string;
  readonly kind: 'mac' | 'linux' | 'actions';
  /** Busy minutes per hour of the week, Monday first: 7 rows × 24 hours, averaged over the range. */
  readonly heat: readonly (readonly number[])[];
  readonly limit: number;
  readonly peak: number;
}

/** mulberry32: small, fast, deterministic. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TITLES: Readonly<Record<ItemKind, readonly string[]>> = {
  feature: [
    'Расписание запуска команды',
    'Граф команды на странице прогона',
    'Экспорт решений в Markdown',
    'Фильтр доски по исполнителю',
    'Напоминание о демо за день',
    'Тёмная тема для вложений',
    'Поиск по чату PM',
    'Быстрое переключение модели роли',
    'Отчёт о прогоне в уведомлении',
    'Метки срочности на задачах',
    'Импорт вех из GitHub',
    'Сводка спринта для владельца',
  ],
  bug: [
    'Двойной пуш при повторе ответа',
    'Таймер очереди не сбрасывается',
    'Ссылка на PR теряет номер',
    'Пустая карточка после архивации',
    'Неверный часовой пояс в демо',
    'Ошибка 412 при быстром сохранении',
  ],
  chore: [
    'Обновить wrangler',
    'Почистить старые миграции',
    'Ускорить e2e на iPhone',
    'Перенести копи в каталог',
  ],
  finding: ['Секрет в логе раннера', 'Лишний scope у токена', 'CSP без frame-ancestors'],
};

const DEV_MODEL: Readonly<Record<Tier, ModelKey>> = { light: 'haiku', standard: 'sonnet', heavy: 'opus' };

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function generate(): {
  items: ItemMock[];
  spend: SpendMock[];
  queue: QueueDayMock[];
} {
  const rnd = seeded(783);
  const items: ItemMock[] = [];
  const spend: SpendMock[] = [];
  const queue: QueueDayMock[] = [];
  const rate: Readonly<Record<string, number>> = {
    'team-console': 1.35,
    'atlas-web': 0.6,
    'ledger-api': 0.45,
  };
  const prBase: Record<string, number> = { 'team-console': 980, 'atlas-web': 212, 'ledger-api': 340 };
  const numBase: Record<string, number> = { 'team-console': 880, 'atlas-web': 140, 'ledger-api': 0 };
  let sequence = 0.31;

  for (const project of PROJECTS) {
    for (let day = HISTORY_START; day <= 0; day += 1) {
      const weekday = (((day + 3) % 7) + 7) % 7; // day 0 is a Thursday: 0 = Monday
      const isWeekend = weekday >= 5;
      // Throughput grows a little over time; weekends are quiet.
      const lambda =
        (rate[project.slug] ?? 0.5) *
        (isWeekend ? 0.35 : 1.15) *
        (0.85 + ((day - HISTORY_START) / 180) * 0.3);
      let merged = 0;
      let p = Math.exp(-lambda);
      let s = p;
      const u = rnd();
      while (u > s && merged < 6) {
        merged += 1;
        p *= lambda / merged;
        s += p;
      }
      // Reviewer context moved to `diff` on day −20: review spend falls; the week of −16…−12 lost a runner.
      const diffReviews = day >= -20;
      let dayBuild = 0;
      let dayCheck = 0;
      const buildByModel: Partial<Record<ModelKey, number>> = {};
      for (let i = 0; i < merged; i += 1) {
        const kindRoll = rnd();
        const kind: ItemKind =
          kindRoll < 0.55 ? 'feature' : kindRoll < 0.8 ? 'bug' : kindRoll < 0.93 ? 'chore' : 'finding';
        const tierRoll = rnd();
        const tier: Tier = tierRoll < 0.3 ? 'light' : tierRoll < 0.88 ? 'standard' : 'heavy';
        // A low-discrepancy draw keeps a week's rework rate close to the trend instead of swinging on 12 PRs.
        sequence = (sequence + 0.6180339887) % 1;
        const reworkChance = 0.18 + (day > -14 ? 0.05 : 0) + (tier === 'heavy' ? 0.12 : 0);
        const rounds = sequence >= reworkChance ? 0 : rnd() < 0.7 ? 1 : rnd() < 0.7 ? 2 : 3;
        const firstQaApproved = rounds === 0 ? rnd() < 0.93 : rnd() < 0.35;
        const changesBy: GateRole[] = [];
        if (rounds > 0) {
          const r = rnd();
          changesBy.push(r < 0.55 ? 'qa' : r < 0.88 ? 'reviewer' : 'security');
          if (rounds > 1 && rnd() < 0.5) changesBy.push(changesBy[0] === 'qa' ? 'reviewer' : 'qa');
        }
        const queueSlow = day >= -16 && day <= -12;
        const waitH = round2((queueSlow ? 9 : 3) + rnd() * (queueSlow ? 20 : 14));
        const buildH = round2((tier === 'light' ? 1.5 : tier === 'standard' ? 4 : 9) + rnd() * 6);
        const reviewH = round2(2 + rounds * (5 + rnd() * 6) + rnd() * 8);
        const devCost =
          (tier === 'light' ? 1.6 : tier === 'standard' ? 5.2 : 13) *
          (1 + rounds * 0.45) *
          (0.8 + rnd() * 0.4);
        const checkCost = (diffReviews ? 1.7 : 3.1) * (1 + rounds * 0.8) * (0.8 + rnd() * 0.4);
        const kindTitles = TITLES[kind];
        const number = (numBase[project.slug] ?? 0) + 1;
        const pr = (prBase[project.slug] ?? 0) + 1 + Math.floor(rnd() * 2);
        numBase[project.slug] = number;
        prBase[project.slug] = pr;
        items.push({
          project: project.slug,
          number,
          title: kindTitles[Math.floor(rnd() * kindTitles.length)] ?? kind,
          kind,
          tier,
          mergedDay: day,
          waitH,
          buildH,
          reviewH,
          pr,
          rounds,
          firstQaApproved,
          changesBy,
          costUsd: round2(devCost + checkCost + 0.7),
          devModel: DEV_MODEL[tier],
        });
        dayBuild += devCost;
        buildByModel[DEV_MODEL[tier]] = (buildByModel[DEV_MODEL[tier]] ?? 0) + devCost;
        dayCheck += checkCost;
      }
      for (const model of MODEL_KEYS) {
        const usd = buildByModel[model];
        if (usd !== undefined)
          spend.push({ project: project.slug, day, family: 'build', model, usd: round2(usd), jobs: merged });
      }
      if (dayCheck > 0) {
        spend.push({
          project: project.slug,
          day,
          family: 'check',
          model: 'sonnet',
          usd: round2(dayCheck * 0.42),
          jobs: merged * 2,
        });
        spend.push({
          project: project.slug,
          day,
          family: 'check',
          model: 'opus',
          usd: round2(dayCheck * 0.58),
          jobs: merged * 2,
        });
      }
      const planUsd =
        (isWeekend ? 0.9 : 3.1) * (project.slug === 'team-console' ? 1 : 0.55) * (0.8 + rnd() * 0.4);
      spend.push({
        project: project.slug,
        day,
        family: 'plan',
        model: 'opus',
        usd: round2(planUsd),
        jobs: isWeekend ? 2 : 7,
      });
      const otherUsd = (isWeekend ? 0.3 : 1.1) * (0.6 + rnd() * 0.8);
      spend.push({
        project: project.slug,
        day,
        family: 'other',
        model: 'sonnet',
        usd: round2(otherUsd),
        jobs: isWeekend ? 1 : 3,
      });
      if (weekday === 1 && project.slug === 'team-console') {
        spend.push({
          project: project.slug,
          day,
          family: 'other',
          model: 'fable',
          usd: round2(2.4 + rnd() * 2),
          jobs: 1,
        });
      }
      const jobs = merged * 4 + (isWeekend ? 3 : 10);
      const slow = day >= -16 && day <= -12;
      const failed = rnd() < 0.25 ? 1 : 0;
      const lost = slow && rnd() < 0.5 ? 1 : 0;
      const cancelled = rnd() < 0.12 ? 1 : 0;
      queue.push({
        project: project.slug,
        day,
        medianMin: round2((slow ? 7 : 2.2) + rnd() * (slow ? 5 : 2.5)),
        p90Min: round2((slow ? 31 : 9) + rnd() * (slow ? 14 : 6)),
        jobs,
        finished: jobs - failed - lost - cancelled,
        failed,
        lost,
        cancelled,
      });
    }
  }
  return { items, spend, queue };
}

const GENERATED = generate();
export const ITEMS: readonly ItemMock[] = GENERATED.items;
export const SPEND: readonly SpendMock[] = GENERATED.spend;
export const QUEUE: readonly QueueDayMock[] = GENERATED.queue;

function heatOf(seed: number, scale: number, nightOwl: boolean): number[][] {
  const rnd = seeded(seed);
  return Array.from({ length: 7 }, (_, weekday) =>
    Array.from({ length: 24 }, (_, hour) => {
      const weekend = weekday >= 5;
      const day = hour >= 9 && hour <= 22;
      const base = day ? 34 : nightOwl && hour <= 3 ? 22 : 4;
      const value = base * (weekend ? 0.35 : 1) * scale * (0.7 + rnd() * 0.6);
      return Math.min(60, Math.round(value));
    }),
  );
}

export const RUNNERS: readonly RunnerMock[] = [
  { id: 'r1', name: 'mac-mini', kind: 'mac', heat: heatOf(11, 1.35, true), limit: 2, peak: 2 },
  { id: 'r2', name: 'build-box', kind: 'linux', heat: heatOf(12, 1.05, false), limit: 2, peak: 2 },
  { id: 'r3', name: 'GitHub Actions', kind: 'actions', heat: heatOf(13, 0.35, false), limit: 4, peak: 3 },
];

/** Scenario the story shows: real data, or one of the page states of UX spec §3. */
export type Scenario = 'ready' | 'loading' | 'empty' | 'short' | 'section-error';
export type Viewer = 'owner' | 'member';

export function dateOfDay(day: number): Date {
  const base = new Date(`${TODAY_ISO}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + day);
  return base;
}
