// Design exploration for #1160 (the whole console in «Пульт»): mock data and ru copy only, never shipped. Copy lives
// here rather than in the templates so the prototype keeps the no-hard-coded-text rule; en is out of scope for an
// exploration.

export type PcScreen =
  'overview' | 'board' | 'task' | 'run' | 'pr' | 'settings-team' | 'runners' | 'needs-you' | 'sign-in';

export type Family = 'intake' | 'plan' | 'build' | 'check' | 'guard' | 'ship';

export const C = {
  product: 'Team Console',
  env: 'Dev',
  projects: 'Проекты',
  allProjects: 'Все проекты',
  needsYou: 'Ждут вас',
  notices: 'Уведомления',
  settings: 'Настройки',
  runners: 'Раннеры',
  account: 'geeera · владелец',
  tabs: ['Вопросы', 'Чат', 'Доска', 'Артефакты', 'Демо'] as const,
  commands: 'Команды',
  back: 'Назад',
  live: 'идёт',

  // overview
  overviewTitle: 'Все проекты',
  overviewLine: 'Три проекта · команда работает в двух',
  statWorking: 'в работе',
  statNeedsYou: 'ждут вас',
  statMergedToday: 'влито сегодня',
  statSpend: 'за месяц',
  sprint: 'Спринт',
  teamRunning: 'Команда · шаг 3 из 20',
  teamIdle: 'Команда не запущена',
  teamPaused: 'Пауза · бюджет',
  needsYouN: 'ждут вас: ',
  lastMerge: 'последнее слияние ',

  // board
  boardTitle: 'Спринт 07',
  boardDue: 'демо 12 декабря · заморозка с 10-го',
  teamCard: 'Команда',
  teamCardLine: 'Разработчики работают: в работе 2, в очереди 1',
  openRun: 'Открыть',
  lanes: ['Очередь', 'В работе', 'Ревью', 'Готово'] as const,
  newTask: 'Новая задача',

  // task
  taskTitle: 'Валидатор настроек команды',
  taskStatus: 'В работе',
  fSprint: 'Спринт',
  fKind: 'Тип',
  fTier: 'Уровень',
  fWho: 'Исполнитель',
  fPr: 'Пулреквест',
  fChecks: 'Проверки',
  kindFeature: 'Функция',
  tierStandard: 'Обычная',
  whoDev: 'Разработчик · Sonnet 5 · 18 мин',
  history: 'История',
  comment: 'Комментировать',
  requestChange: 'Попросить PM',

  // pr
  prShort: 'PR #',
  prOpen: 'открыт',
  prTitle: 'feat: team config validator (#412)',
  prBranch: 'feature/412-config-validator → dev',
  gateTitle: 'Гейт слияния',
  gateWaiting: 'Ждёт ревью: нужен ответ «Ревью»',
  gateWhy: 'Почему эти проверки',
  ci: 'CI',
  ciPass: 'прошёл · 41 тест',
  required: 'обязательна',
  notRequired: 'не требуется: изменение не трогает пути безопасности',
  approved: 'Одобрено',
  changes: 'Нужны правки',
  pending: 'Ожидает',
  openOnGithub: 'Открыть на GitHub',

  // settings team
  teamSettings: 'Команда проекта',
  preset: 'Набор',
  presets: ['Экономно', 'Рекомендуемо', 'Максимум'] as const,
  rolesTitle: 'Роли',
  gatesTitle: 'Проверки перед слиянием',
  qaRule: 'QA',
  reviewRule: 'Ревью',
  always: 'Всегда',
  codeOnly: 'Только для кода',
  rework: 'Доработок до',
  save: 'Сохранить',
  history2: 'История',
  locked: 'всегда включена',

  // runners
  runnersTitle: 'Раннеры',
  runnersLine: 'Машины, на которых работает команда',
  addRunner: 'Добавить раннер',
  online: 'в сети',
  offline: 'не в сети · 2 ч',
  onDemand: 'по запросу',
  version: 'версия',
  projectsAll: 'все проекты',
  roleKeys: 'ключи ролей',
  jobsNow: 'сейчас',

  // needs you
  needsYouTitle: 'Ждут вас',
  needsYouLine: 'Три решения в двух проектах',
  recommended: 'Рекомендация',
  approve: 'Одобрить',
  reject: 'Отклонить',
  answered: 'Принято',
  budgetTitle: 'Бюджет месяца исчерпан',
  budgetLine: 'shop-api: $300 из $300. Команда на паузе до 1 января.',
  budgetResume: 'Продолжить в этом месяце',
  budgetRaise: 'Поднять бюджет',

  // sign in
  signInTitle: 'Консоль команды',
  signInLine: 'Войдите, чтобы увидеть вопросы, доску и работу команды.',
  signInButton: 'Войти через Cloudflare Access',
  signInFoot: 'Вход — по почте владельца или приглашению.',
} as const;

export interface PcProject {
  readonly name: string;
  readonly repo: string;
  readonly family: Family;
  readonly state: 'running' | 'idle' | 'paused';
  readonly done: number;
  readonly total: number;
  readonly needsYou: number;
  readonly lastMerge: string;
}

export const PROJECTS: readonly PcProject[] = [
  {
    name: 'team-console',
    repo: 'geeera/team-console',
    family: 'build',
    state: 'running',
    done: 9,
    total: 14,
    needsYou: 1,
    lastMerge: '14:52',
  },
  {
    name: 'shop-api',
    repo: 'geeera/shop-api',
    family: 'plan',
    state: 'paused',
    done: 5,
    total: 11,
    needsYou: 2,
    lastMerge: 'вчера',
  },
  {
    name: 'docs-site',
    repo: 'geeera/docs-site',
    family: 'check',
    state: 'idle',
    done: 6,
    total: 6,
    needsYou: 0,
    lastMerge: '2 дек',
  },
];

export interface PcItem {
  readonly n: number;
  readonly title: string;
  readonly tier: 'light' | 'standard' | 'heavy';
  readonly pr: number | null;
  readonly live: boolean;
  readonly ci: 'pass' | 'pending' | 'fail' | null;
}

export const LANES: readonly (readonly PcItem[])[] = [
  [
    { n: 420, title: 'Пустое состояние истории настроек', tier: 'light', pr: null, live: false, ci: null },
    { n: 423, title: 'Подсказка о лимите шагов', tier: 'light', pr: null, live: false, ci: null },
  ],
  [
    { n: 412, title: 'Валидатор настроек команды', tier: 'standard', pr: 455, live: true, ci: 'pass' },
    { n: 418, title: 'Переключатель «Схема · Шаги»', tier: 'light', pr: null, live: true, ci: null },
  ],
  [{ n: 409, title: 'Ключи ролей в раннере', tier: 'heavy', pr: 451, live: false, ci: 'pending' }],
  [
    { n: 401, title: 'Выход из чата PM', tier: 'standard', pr: 447, live: false, ci: 'pass' },
    { n: 398, title: 'Ограничение повторов', tier: 'light', pr: 444, live: false, ci: 'pass' },
    { n: 395, title: 'Иконки окружений', tier: 'light', pr: 440, live: false, ci: 'pass' },
  ],
];

export const TIER_WORD: Readonly<Record<PcItem['tier'], string>> = {
  light: 'простая',
  standard: 'обычная',
  heavy: 'сложная',
};

export interface PcEvent {
  readonly at: string;
  readonly who: string;
  readonly text: string;
  readonly family: Family;
}

export const TASK_EVENTS: readonly PcEvent[] = [
  { at: '15:09', who: 'Разработчик', text: 'pnpm test: 41 passed', family: 'build' },
  { at: '14:58', who: 'Разработчик', text: 'Связал PR #455', family: 'build' },
  { at: '14:41', who: 'Оркестратор', text: 'Передал задачу разработчику', family: 'plan' },
  { at: '11:20', who: 'Вы', text: 'Одобрили задачу', family: 'intake' },
];

export interface PcVerdict {
  readonly role: string;
  readonly family: Family;
  readonly state: 'approved' | 'changes' | 'pending' | 'skip';
  readonly node: 'qa' | 'reviewer' | 'security';
  readonly line: string;
}

export const VERDICTS: readonly PcVerdict[] = [
  {
    role: 'QA',
    family: 'check',
    node: 'qa',
    state: 'approved',
    line: 'Sonnet 5 · на текущем коммите · 12 мин назад',
  },
  { role: 'Ревью', family: 'check', node: 'reviewer', state: 'pending', line: 'Opus 5.5 · в очереди' },
  { role: 'Безопасность', family: 'guard', node: 'security', state: 'skip', line: '' },
];

export interface PcRole {
  readonly name: string;
  readonly family: Family;
  readonly on: boolean;
  readonly locked: boolean;
  readonly model: string;
  readonly limits: string;
}

export const ROLES: readonly PcRole[] = [
  {
    name: 'PM',
    family: 'intake',
    on: true,
    locked: true,
    model: 'Opus 5.5',
    limits: '30 мин · 200 шагов · 1 сразу',
  },
  {
    name: 'Оркестратор',
    family: 'plan',
    on: true,
    locked: true,
    model: 'Opus 5.5',
    limits: '20 мин · 150 шагов · 1 сразу',
  },
  {
    name: 'Разработчик',
    family: 'build',
    on: true,
    locked: true,
    model: 'Sonnet 5',
    limits: '90 мин · 400 шагов · 2 сразу',
  },
  {
    name: 'Разработчик, сложные задачи',
    family: 'build',
    on: false,
    locked: false,
    model: 'Fable 5.1',
    limits: '120 мин · 600 шагов · 1 сразу',
  },
  {
    name: 'QA',
    family: 'check',
    on: true,
    locked: true,
    model: 'Sonnet 5',
    limits: '45 мин · 200 шагов · 2 сразу',
  },
  {
    name: 'Ревью',
    family: 'check',
    on: true,
    locked: true,
    model: 'Opus 5.5',
    limits: '45 мин · 200 шагов · 2 сразу',
  },
  {
    name: 'Безопасность',
    family: 'guard',
    on: true,
    locked: true,
    model: 'Opus 5.5',
    limits: '45 мин · 200 шагов · 1 сразу',
  },
];

export interface PcRunner {
  readonly name: string;
  readonly kind: string;
  readonly state: 'online' | 'offline' | 'demand';
  readonly version: string;
  readonly keys: readonly string[];
  readonly now: string;
}

export const RUNNERS: readonly PcRunner[] = [
  {
    name: 'MacBook Pro',
    kind: 'macOS · пользователь',
    state: 'online',
    version: '0.9.2',
    keys: ['QA', 'Ревью', 'Безопасность'],
    now: 'Задача #412, ревью PR #451',
  },
  {
    name: 'build-box',
    kind: 'Linux · контейнер',
    state: 'offline',
    version: '0.9.1',
    keys: ['QA'],
    now: '',
  },
  {
    name: 'GitHub Actions',
    kind: 'по запросу · ключ на задачу',
    state: 'demand',
    version: '0.9.2',
    keys: [],
    now: '',
  },
];

export interface PcQuestion {
  readonly project: string;
  readonly n: number;
  readonly title: string;
  readonly question: string;
  readonly recommendation: string;
  readonly answered: boolean;
}

export const QUESTIONS: readonly PcQuestion[] = [
  {
    project: 'team-console',
    n: 781,
    title: 'Граф команды: какой вид?',
    question: 'Оставить вид «Списком» рядом со схемой?',
    recommendation: 'Убрать — доступность встроена в саму схему.',
    answered: true,
  },
  {
    project: 'shop-api',
    n: 214,
    title: 'Повторная оплата при таймауте',
    question: 'Повторять списание автоматически после таймаута банка?',
    recommendation: 'Нет: сначала проверить статус платежа, потом повторять.',
    answered: false,
  },
  {
    project: 'shop-api',
    n: 219,
    title: 'Срок хранения корзины',
    question: 'Сколько хранить брошенную корзину?',
    recommendation: '14 дней, затем удалять без следа.',
    answered: false,
  },
];
