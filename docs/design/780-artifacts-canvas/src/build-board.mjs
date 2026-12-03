// #780 prototype data: picks real screens from docs/design, infers device / theme / state the way the board read
// model would (UX spec §7, G1 fallback), writes small WebP copies for the Storybook preview and the board as a TS
// module. Run from the repo root: `node docs/design/780-artifacts-canvas/src/build-board.mjs`.
// Design tooling only (a `src` folder under docs/design is skipped by the artifacts reader).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const ROOT = 'docs/design';
const PROTO = 'libs/console/features/design-viewer/src/lib/design-780';
const OUT = join(PROTO, 'shots');
const MAC_W = 1100;
const PHONE_W = 375;
const PHONE_ASPECT = 812 / 375;

/** What the board shows: a curated slice of the real folders, enough to read as the team's whole design history. */
const FEATURES = [
  {
    issue: 781,
    title: { ru: 'Команда как живая схема', en: 'The team as a live graph' },
    stamp: 'awaiting',
    links: { designPr: 1149 },
    decisions: ['0010'],
    interactive: false,
    rounds: [
      { id: 'r3', label: { ru: 'Раунд 3 · Пульт', en: 'Round 3 · Control room' }, dir: '781-team-graph', match: /^(mac|phone)-/ },
      {
        id: 'r2',
        label: { ru: 'Раунд 2 · направления', en: 'Round 2 · directions' },
        dir: '781-team-graph/v2',
        match: /\.png$/,
        picked: '2-night',
      },
      { id: 'r1', label: { ru: 'Раунд 1 · Paper Desk', en: 'Round 1 · Paper Desk' }, git: 'aa8faea2', dir: '781-team-graph', match: /^(mac|phone)-/ },
    ],
  },
  {
    issue: 780,
    title: { ru: 'Артефакты как холст', en: 'Artifacts as a canvas' },
    stamp: 'awaiting',
    links: {},
    decisions: [],
    interactive: false,
    rounds: [],
  },
  {
    issue: 1042,
    title: { ru: 'Старт и стоп команды', en: 'Start and stop the team' },
    stamp: 'merged',
    links: { prs: [1078] },
    decisions: ['0010'],
    interactive: false,
    rounds: [{ id: 'r1', dir: '1042-orchestration-controls', match: /\.png$/ }],
  },
  {
    issue: 775,
    title: { ru: 'Запуск сейчас', en: 'Run now' },
    stamp: 'merged',
    links: { designPr: 804, prs: [805, 829] },
    decisions: ['0008'],
    interactive: true,
    rounds: [{ id: 'r1', dir: '775-run-now', match: /^(mac-0[1-6]|phone-(0[1-9]|1[0-2]))/ }],
  },
  {
    issue: 766,
    title: { ru: 'Широкий экран', en: 'Wide screens' },
    stamp: 'merged',
    links: { designPr: 774, prs: [789] },
    decisions: ['0002'],
    interactive: true,
    rounds: [{ id: 'r1', dir: '766-wide-screen', match: /^766-(artifacts|board|designs|needs|questions|demo)-(1440|375)-(light|dark)\.png$/ }],
  },
  {
    issue: 688,
    title: { ru: 'Настройки › Команда', en: 'Settings › Team' },
    stamp: 'merged',
    links: { designPr: 754, prs: [765, 777] },
    decisions: ['0009'],
    interactive: true,
    rounds: [
      {
        id: 'r1',
        dir: '688-settings-team',
        match: /^(mac-0[1-8]|mac-1[01]|phone-0[1-9]|phone-1[0-4]|phone-2[3-8])/,
      },
    ],
  },
  {
    issue: 759,
    title: { ru: 'Подключение GitHub Actions', en: 'GitHub Actions setup' },
    stamp: 'merged',
    links: { designPr: 764, prs: [869] },
    decisions: ['0008'],
    interactive: true,
    rounds: [{ id: 'r1', dir: '759-actions-onboarding', match: /^(mac-0[1-8]|phone-(01|03|05|06|08|17|20|22|23|26|27|32))/ }],
  },
  {
    issue: 761,
    title: { ru: 'Установка приложения', en: 'Install the app' },
    stamp: 'merged',
    links: { designPr: 763, prs: [776] },
    decisions: [],
    interactive: true,
    rounds: [{ id: 'r1', dir: '761-install-prompt', match: /^(mac-(01|02|03|04|11|12|17|18)|phone-(01|02|03|04|07|08|14|16|23|24))/ }],
  },
  {
    issue: 750,
    title: { ru: 'Окружение проекта', en: 'Project environment' },
    stamp: 'merged',
    links: { designPr: 760, prs: [773] },
    decisions: [],
    interactive: true,
    rounds: [{ id: 'r1', dir: '750-project-environment', match: /^(mac-0[1-7]|mac-10|phone-(01|03|04|08|09|10|12|13|16|23))/ }],
  },
  {
    issue: 277,
    title: { ru: 'Просмотр дизайна', en: 'Design viewer' },
    stamp: 'merged',
    links: { designPr: 279, prs: [293] },
    decisions: ['0002'],
    interactive: true,
    rounds: [{ id: 'r1', dir: '277-design-viewer', match: /\.png$/ }],
  },
  {
    issue: 275,
    title: { ru: 'Доска: главное на первом экране', en: 'Board: what matters first' },
    stamp: 'merged',
    links: { designPr: 279, prs: [292] },
    decisions: [],
    interactive: true,
    rounds: [{ id: 'r1', dir: '275-board-compact', match: /\.png$/ }],
  },
];

const DECISIONS = [
  { ref: '0010', title: { ru: 'ADR 0010 Оркестрация из консоли', en: 'ADR 0010 Console-driven orchestration' }, date: '2026-11-26' },
  { ref: '0009', title: { ru: 'ADR 0009 Настройки команды — версионируемый контракт', en: 'ADR 0009 Team configuration as a versioned contract' }, date: '2026-11-16' },
  { ref: '0008', title: { ru: 'ADR 0008 Несколько аккаунтов и где идут задачи', en: 'ADR 0008 Multi-tenant console and where jobs run' }, date: '2026-11-09' },
  { ref: '0002', title: { ru: 'ADR 0002 Визуальное направление — Paper Desk', en: 'ADR 0002 Visual direction — Paper Desk' }, date: '2026-09-29' },
  { ref: '0011', title: { ru: 'ADR 0011 Чат с PM в консоли', en: 'ADR 0011 PM chat on the console' }, date: '2026-11-30' },
  { ref: '0006', title: { ru: 'ADR 0006 Консоль как источник правды', en: 'ADR 0006 The console as the source of truth' }, date: '2026-11-04' },
];

/** State words for the keys the file names carry; anything missing falls back to the caption or the key itself. */
const STATE_WORDS = {
  'ready': ['Готов к работе', 'Ready'],
  'none-owner': ['Нет раннера · владелец', 'No runner · owner'],
  'd3-other-owner': ['Раннер другого владельца', 'Another owner’s runner'],
  'member-offline': ['Участник · не в сети', 'Member · offline'],
  'console-tracker': ['Трекер консоли', 'Console tracker'],
  'queued': ['В очереди', 'Queued'],
  'offline': ['Не в сети', 'Offline'],
  'none-member': ['Нет раннера · участник', 'No runner · member'],
  'member-ready': ['Участник · готов', 'Member · ready'],
  'member-paused': ['Участник · пауза', 'Member · paused'],
  'd3-runner-owner': ['Владелец раннера', 'Runner owner'],
  'refused': ['Отказ', 'Refused'],
  'loaded': ['Загружено', 'Loaded'],
  'roles': ['Роли', 'Roles'],
  'model-picker': ['Выбор модели', 'Model picker'],
  'review-and-save': ['Проверка и сохранение', 'Review and save'],
  'conflict': ['Конфликт 412', 'Conflict 412'],
  'conflict-412': ['Конфликт 412', 'Conflict 412'],
  'history': ['История', 'History'],
  'revision-diff': ['Разница версий', 'Revision diff'],
  'budget-used-up': ['Бюджет исчерпан', 'Budget used up'],
  'waived-month': ['Месяц без лимита', 'Waived month'],
  'locked-roles': ['Закреплённые роли', 'Locked roles'],
  'preset-confirm': ['Смена пресета', 'Preset confirm'],
  'subscription-confirm': ['Подписка · подтверждение', 'Subscription confirm'],
  'subscription-hosted': ['Подписка · хостинг', 'Subscription · hosted'],
  'access-source-hosted': ['Доступ · хостинг', 'Access · hosted'],
  'save-network-error': ['Ошибка сети при сохранении', 'Save network error'],
  'conflict-keep-mine': ['Конфликт · оставить моё', 'Conflict · keep mine'],
  'invalid': ['Ошибка в поле 422', 'Invalid 422'],
  'invalid-422': ['Ошибка в поле 422', 'Invalid 422'],
  'not-owner': ['Не владелец 403', 'Not owner 403'],
  'not-owner-403': ['Не владелец 403', 'Not owner 403'],
  'loading-slow': ['Долгая загрузка', 'Slow loading'],
  'empty': ['Пусто', 'Empty'],
  'error': ['Ошибка', 'Error'],
  'leave-unsaved': ['Уйти без сохранения', 'Leave unsaved'],
  'setup-two-rows': ['Настройка: две строки', 'Setup: two rows'],
  'partial': ['Частично', 'Partial'],
  'step4-pr-open': ['Шаг 4 · PR открыт', 'Step 4 · PR open'],
  'copy-path': ['Копировать путь', 'Copy path'],
  'success': ['Готово', 'Success'],
  'forbidden': ['Нет доступа', 'Forbidden'],
  'runners-not-ready': ['Раннеры не готовы', 'Runners not ready'],
  'perms': ['Разрешения', 'Permissions'],
  'partial-top': ['Частично · начало', 'Partial · top'],
  'step4-open-pr': ['Шаг 4 · открыть PR', 'Step 4 · open PR'],
  'permissions-not-accepted': ['Разрешения не приняты', 'Permissions not accepted'],
  'pr-open': ['PR открыт', 'PR open'],
  'all-ready': ['Всё готово', 'All ready'],
  'success-stamp': ['Печать «Готово»', 'Success stamp'],
  'github-unavailable': ['GitHub недоступен', 'GitHub unavailable'],
  'offline-never': ['Не в сети · ни разу', 'Offline · never loaded'],
  'member-forbidden': ['Участник · нет доступа', 'Member · forbidden'],
  'card-chrome': ['Карточка · Chrome', 'Card · Chrome'],
  'card-project-space': ['Карточка в проекте', 'Card in a project'],
  'install-window-open': ['Окно установки', 'Install window'],
  'install-accepted': ['Установлено', 'Installed'],
  'settings-can-install': ['Настройки · можно установить', 'Settings · can install'],
  'settings-safari': ['Настройки · Safari', 'Settings · Safari'],
  'safari-hint': ['Подсказка Safari', 'Safari hint'],
  'card-android': ['Карточка · Android', 'Card · Android'],
  'card-space-bottom-bar': ['Карточка над панелью', 'Card above the bar'],
  'card-iphone-safari': ['Карточка · iPhone Safari', 'Card · iPhone Safari'],
  'iphone-steps-open': ['Шаги для iPhone', 'iPhone steps'],
  'settings-iphone': ['Настройки · iPhone', 'Settings · iPhone'],
  'card-space': ['Карточка в проекте', 'Card in a project'],
  'iphone-steps': ['Шаги для iPhone', 'iPhone steps'],
  'setup-new-row': ['Новая строка', 'New row'],
  'project-missing': ['Проекту не хватает', 'Project missing'],
  'guide-routine': ['Инструкция', 'Guide'],
  'all-set': ['Всё настроено', 'All set'],
  'settings-operator': ['Настройки оператора', 'Operator settings'],
  'console-environment': ['Окружение в консоли', 'Console environment'],
  'guide-optional': ['Необязательное', 'Optional'],
  'missing': ['Не хватает', 'Missing'],
  'missing-rows': ['Не хватает строк', 'Missing rows'],
  'offline-snapshot': ['Снимок без сети', 'Offline snapshot'],
  'rate-limited': ['Лимит запросов', 'Rate limited'],
  'images': ['Картинки', 'Images'],
  'interactive-blocked': ['Интерактивно · нельзя', 'Interactive · blocked'],
  'all-screens': ['Все экраны', 'All screens'],
  'interactive': ['Интерактивно', 'Interactive'],
  'no-access': ['Нет доступа', 'No access'],
  'no-sprint': ['Нет спринта', 'No sprint'],
  'pr-tab': ['Вкладка PR', 'PR tab'],
  'pr-failed': ['PR упал', 'PR failed'],
  'details-variant-a': ['Подробности · вариант А', 'Details · variant A'],
  'details-variant-b': ['Подробности · вариант Б', 'Details · variant B'],
  'gate-variant-b': ['Проверка QA · вариант Б', 'QA gate · variant B'],
  running: ['Идёт прогон', 'Running'],
  details: ['Подробности', 'Details'],
  'gate-details': ['Проверка QA', 'QA gate'],
  waiting: ['Ждёт вас', 'Waiting for you'],
  problem: ['Сбой', 'Failure'],
  paused: ['Пауза', 'Paused'],
  'runner-offline': ['Раннер не в сети', 'Runner offline'],
  idle: ['Не запущена', 'Idle'],
  ended: ['Прогон завершён', 'Run ended'],
  loading: ['Загрузка', 'Loading'],
  list: ['Списком', 'As a list'],
  member: ['Участник', 'Member'],
  stale: ['Устарело', 'Stale'],
  'merge-stamp': ['Печать «Влито»', 'The merge stamp'],
  'merge-stamp-reduced-motion': ['Влито · без движения', 'Merge · reduced motion'],
  'stop-confirm': ['Подтверждение стопа', 'Stop confirm'],
  artifacts: ['Артефакты', 'Artifacts'],
  board: ['Доска', 'Board'],
  designs: ['Дизайны', 'Designs'],
  needs: ['Ждут вас', 'Needs you'],
  questions: ['Вопросы', 'Questions'],
  demo: ['Демо', 'Demo'],
  studio: ['Студия', 'Studio'],
  night: ['Пульт', 'Control room'],
  paper: ['Печать', 'Print'],
  'studio-details': ['Студия · подробности', 'Studio · details'],
  'night-details': ['Пульт · подробности', 'Control room · details'],
  'paper-details': ['Печать · подробности', 'Print · details'],
  'studio-merge-moment': ['Студия · слияние', 'Studio · merge'],
  'night-merge-moment': ['Пульт · слияние', 'Control room · merge'],
  'paper-merge-moment': ['Печать · слияние', 'Print · merge'],
};

function deviceOf(stem) {
  if (/(^|-)phone(-|$)/.test(stem)) return 'phone';
  if (/(^|-)mac(-|$)/.test(stem)) return 'mac';
  const width = /-(\d{3,4})(-|$)/.exec(stem);
  if (width !== null) {
    const px = Number(width[1]);
    if (px <= 480) return 'phone';
    if (px >= 1024) return 'mac';
  }
  // A v2 «details» or «merge» shot is a Mac crop.
  return 'mac';
}

function themeOf(stem) {
  return /(^|-)dark(-|$)/.test(stem) ? 'dark' : 'light';
}

/** `mac-02-running-dark` → `running`; `766-board-375-light` → `board`; `2-night-mac-light` → `night`. */
function stateKeyOf(stem) {
  return stem
    .replace(/^\d+-/, '')
    .replace(/^(mac|phone)-\d+-/, '')
    .replace(/-(mac|phone)(?=-|$)/, '')
    .replace(/-\d{3,4}(?=-|$)/, '')
    .replace(/-(en-)?(light|dark)$/, '')
    .replace(/^en-(dark|light)-/, '')
    .replace(/-(en-)?(dark|light)-/, '-')
    .replace(/^(\d+-)/, '');
}

function variantOf(stem) {
  const match = /^\d+-(studio|night|paper)-/.exec(stem);
  return match === null ? null : `${stem.split('-')[0]}-${match[1]}`;
}

function captionsOf(dir, gitRev) {
  const path = join(ROOT, dir, 'screens.json');
  let text = null;
  if (gitRev !== undefined) {
    try {
      text = execFileSync('git', ['show', `${gitRev}:${path}`], { encoding: 'utf8' });
    } catch {
      text = null;
    }
  } else if (existsSync(path)) {
    text = readFileSync(path, 'utf8');
  }
  if (text === null) return new Map();
  const list = JSON.parse(text);
  return new Map(list.map((entry) => [entry.file, entry.title]));
}

function filesOf(round) {
  if (round.git !== undefined) {
    const out = execFileSync('git', ['ls-tree', '--name-only', round.git, `${ROOT}/${round.dir}/`], {
      encoding: 'utf8',
    });
    return out
      .split('\n')
      .map((line) => line.slice(line.lastIndexOf('/') + 1))
      .filter((name) => name.endsWith('.png'));
  }
  return readdirSync(join(ROOT, round.dir)).filter((name) => name.endsWith('.png'));
}

async function bytesOf(round, file) {
  if (round.git !== undefined) {
    return execFileSync('git', ['show', `${round.git}:${ROOT}/${round.dir}/${file}`], {
      maxBuffer: 64 * 1024 * 1024,
    });
  }
  return readFileSync(join(ROOT, round.dir, file));
}

async function thumbOf(input, device, outName) {
  const image = sharp(input);
  const meta = await image.metadata();
  let pipeline = sharp(input);
  if (device === 'phone') {
    const height = Math.min(meta.height, Math.round(meta.width * PHONE_ASPECT));
    pipeline = pipeline.extract({ left: 0, top: 0, width: meta.width, height });
  }
  const targetW = device === 'phone' ? PHONE_W : MAC_W;
  const out = await pipeline
    .resize({ width: Math.min(targetW, meta.width) })
    .webp({ quality: 72 })
    .toBuffer({ resolveWithObject: true });
  writeFileSync(join(OUT, outName), out.data);
  return { w: out.info.width, h: out.info.height, bytes: out.data.length };
}

function labelOf(key, caption) {
  const words = STATE_WORDS[key];
  if (words !== undefined) return { ru: words[0], en: words[1] };
  const fromCaption =
    caption === undefined
      ? null
      : caption
          .replace(/^(Mac|iPhone|Телефон)\s*·\s*/i, '')
          .replace(/,\s*тёмная тема$/i, '')
          .replace(/\s*·\s*(светлая|тёмная)$/i, '');
  const human = key.replace(/-/g, ' ');
  const ru = fromCaption ?? human;
  return { ru: ru.charAt(0).toUpperCase() + ru.slice(1), en: human.charAt(0).toUpperCase() + human.slice(1) };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  let total = 0;
  const features = [];
  for (const feature of FEATURES) {
    const rounds = [];
    for (const round of feature.rounds) {
      const captions = captionsOf(round.dir, round.git);
      const screens = [];
      for (const file of filesOf(round).filter((name) => round.match.test(name)).sort()) {
        const stem = file.replace(/\.png$/, '');
        const device = deviceOf(stem);
        const key = stateKeyOf(stem);
        const out = `${feature.issue}-${round.id}-${stem}.webp`;
        const size = await thumbOf(await bytesOf(round, file), device, out);
        total += size.bytes;
        screens.push({
          file,
          src: `design-780/${out}`,
          w: size.w,
          h: size.h,
          device,
          theme: themeOf(stem),
          state: key,
          stateLabel: labelOf(key, captions.get(file)),
          caption: captions.get(file) ?? null,
          variant: variantOf(stem),
        });
      }
      rounds.push({
        id: round.id,
        label: round.label ?? null,
        picked: round.picked ?? null,
        path: `docs/design/${round.dir}`,
        screens,
      });
    }
    features.push({
      issue: feature.issue,
      title: feature.title,
      stamp: feature.stamp,
      links: feature.links,
      decisions: feature.decisions,
      interactive: feature.interactive,
      rounds,
    });
  }
  const body =
    '// Generated by docs/design/780-artifacts-canvas/src/build-board.mjs — do not edit by hand.\n' +
    "import type { BoardData } from './canvas.model';\n\n" +
    `export const BOARD: BoardData = ${JSON.stringify({ features, decisions: DECISIONS }, null, 2)};\n`;
  writeFileSync(join(PROTO, 'canvas.board.generated.ts'), body);
  const count = features.reduce((n, f) => n + f.rounds.reduce((m, r) => m + r.screens.length, 0), 0);
  console.log(`${count} screens, ${(total / 1024 / 1024).toFixed(1)} MB of WebP`);
}

await main();
