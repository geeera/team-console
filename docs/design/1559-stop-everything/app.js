// #1559 Stop everything, static mock: ?state=<id>&theme=light|dark&device=mac|phone|phone320 (&shot=1 hides the
// toolbar, &motion=reduce stills motion, &at=resume scrolls to the resume section, &audit=1 writes a contrast and
// overflow report into the page). Copy is the UX spec's (docs/design/ux/1559-stop-everything.md), ru, formal «вы».
// Account «Студия Север», projects atlas / harbor / storify and computers mac-studio / mac-mini are invented.
'use strict';

const GLYPHS = {
  x: 'M6 6l12 12M18 6L6 18',
  'chevron-down': 'M6 9l6 6 6-6',
  'chevron-right': 'M9 6l6 6-6 6',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9L2.7 17.2A2 2 0 004.4 20h15.2a2 2 0 001.7-2.8L13.7 3.9a2 2 0 00-3.4 0z',
  inbox: 'M3 13l2.5-8h13L21 13M3 13v6h18v-6M3 13h5l1.5 3h5L16 13h5',
  search: 'M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15zM21 21l-5-5',
  plus: 'M12 5v14M5 12h14',
  settings:
    'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  github:
    'M15 22v-4a3.5 3.5 0 00-1-2.5c3-.3 6-1.5 6-6.5a5 5 0 00-1.4-3.5 4.6 4.6 0 00-.1-3.5s-1.1-.3-3.5 1.3a12 12 0 00-6 0C6.6 1.7 5.5 2 5.5 2a4.6 4.6 0 00-.1 3.5A5 5 0 004 9c0 5 3 6.2 6 6.5a3.5 3.5 0 00-1 2.5v4M9 18c-4.5 1.5-4.5-2.5-6-3',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chat: 'M4 5h16v11H9l-5 4z',
  board: 'M4 4h16v16H4zM9 4v16M15 4v16',
  chart: 'M3 20h18M6 20v-7M12 20V5M18 20v-10',
  gauge: 'M3.5 17.5a8.5 8.5 0 0117 0M12 17.5l4-5M3.5 20.5h17',
  decisions: 'M6 3.5h8.5L18 7v13.5H6zM14.5 3.5V7H18M9 13.5l2 2 4-4.5',
  hourglass: 'M7 3.5h10M7 20.5h10M8 3.5v3.2l4 5.3-4 5.3v3.2M16 3.5v3.2L12 12l4 5.3v3.2',
  flag: 'M6 21V4M6 4.5h11l-2.5 4 2.5 4H6',
  stack: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  play: 'M7 4l12 8-12 8z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  offline: 'M2 8.5a15 15 0 0120 0M5.5 12a10 10 0 0113 0M9 15.5a5 5 0 016 0M12 19v.5M3 3l18 18',
  sliders: 'M5 7h8M17 7h2M5 17h2M11 17h8M15 9a2 2 0 100-4 2 2 0 000 4zM9 19a2 2 0 100-4 2 2 0 000 4z',
  clock: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 7.5V12l3 2',
  bell: 'M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 20.5a2 2 0 004 0',
  more: 'M6.5 11.2a.8.8 0 110 1.6.8.8 0 010-1.6zM12 11.2a.8.8 0 110 1.6.8.8 0 010-1.6zM17.5 11.2a.8.8 0 110 1.6.8.8 0 010-1.6z',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7v.5M8 17v.5M12 7h4M12 17h4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  // NEW for #1559, the one kit addition: `stop`, a rounded square on the 24 grid (the media "stop" sign).
  stop: 'M8 6h8a2 2 0 012 2v8a2 2 0 01-2 2H8a2 2 0 01-2-2V8a2 2 0 012-2z',
};

const icon = (name, size = '') =>
  `<span class="tc-icon${size ? ' tc-icon--' + size : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="${GLYPHS[name]}"/></svg></span>`;
const chip = (text, tone = '', extra = '') =>
  `<span class="tc-chip${tone ? ' tc-chip--' + tone : ''}"${extra}>${text}</span>`;
const badge = (n, label) => `<span class="tc-chip tc-chip--accent">${n}<span class="tc-sr-only">${label}</span></span>`;

const ACC = 'Студия Север';
const AT = '14:05';

/*
 * Each state: screen (board | stop), stopped, nav (the phone's navigation sheet), sheet, page (stop page variant),
 * at (scroll target). Sheet ids: confirm, stopping, err-offline, checking, err-not-stopped, err-unknown, resume.
 */
const S = {
  idle: { label: 'Работа идёт: где кнопка', screen: 'board' },
  nav: { label: 'Телефон: меню с кнопкой', screen: 'board', nav: true },
  confirm: { label: 'Подтверждение', screen: 'board', sheet: 'confirm' },
  stopping: { label: 'Останавливаем…', screen: 'board', sheet: 'stopping' },
  'err-offline': { label: 'Ошибка: нет сети', screen: 'board', sheet: 'err-offline' },
  checking: { label: 'Связь прервалась: проверяем', screen: 'board', sheet: 'checking' },
  'err-not-stopped': { label: 'Проверили: не остановлено', screen: 'board', sheet: 'err-not-stopped' },
  'err-unknown': { label: 'Неизвестно, остановилось ли', screen: 'board', sheet: 'err-unknown' },
  result: { label: 'Результат: часть ждёт ответа', screen: 'stop', stopped: true, page: 'waiting', helpOpen: true },
  'board-stopped': { label: 'Доска, пока работа остановлена', screen: 'board', stopped: true },
  'nav-stopped': { label: 'Телефон: меню, пока работа остановлена', screen: 'board', stopped: true, nav: true },
  resume: { label: 'Возобновить: раздел страницы', screen: 'stop', stopped: true, page: 'waiting', at: 'resume' },
  'resume-sheet': { label: 'Возобновить: подтверждение', screen: 'stop', stopped: true, page: 'waiting', at: 'resume', sheet: 'resume' },
  resumed: { label: 'Работа возобновлена', screen: 'stop', page: 'resumed' },
};

const q = new URLSearchParams(location.search);
const id = S[q.get('state')] ? q.get('state') : 'idle';
const st = S[id];
const theme = q.get('theme');
if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
if (q.get('motion') === 'reduce') document.documentElement.dataset.motion = 'reduce';
const device = q.get('device');
const isShot = q.get('shot') === '1';
const root = document.getElementById('root');
const phone = innerWidth < 520;
const sidebarShown = innerWidth >= 900;

/* ---------------- the stop control: sidebar foot and navigation sheet ---------------- */
function stopRow(where) {
  if (st.stopped) {
    const current = st.screen === 'stop' ? ' aria-current="page"' : '';
    return `<div class="tc-list-row"><a class="tc-list-row__surface" href="#" data-go="result" data-testid="${where}-stop"${current}
      aria-label="Работа остановлена с ${AT}. Открыть подробности">
      <span class="tc-list-row__leading">${icon('stop')}</span>
      <span class="tc-list-row__text"><span class="tc-list-row__title">Работа остановлена</span></span>
      <span class="tc-list-row__trailing">${chip('Стоп', 'warning', ' aria-hidden="true"')}</span></a></div>`;
  }
  return `<div class="tc-list-row"><button class="tc-list-row__surface" type="button" data-go="confirm" data-testid="${where}-stop"
    aria-label="Остановить всю работу">
    <span class="tc-list-row__leading">${icon('stop')}</span>
    <span class="tc-list-row__text"><span class="tc-list-row__title">Остановить всё</span></span></button></div>`;
}

const navRow = (ic, label, trailing = '', current = false) =>
  `<div class="tc-list-row"><a class="tc-list-row__surface" href="#" data-noop${current ? ' aria-current="page"' : ''}>
    <span class="tc-list-row__leading">${icon(ic)}</span>
    <span class="tc-list-row__text"><span class="tc-list-row__title">${label}</span></span>
    ${trailing ? `<span class="tc-list-row__trailing">${trailing}</span>` : ''}</a></div>`;

const topRows = () =>
  navRow('inbox', 'Ждут вас', badge(3, 'Ждут вас: 3')) +
  navRow('bell', 'Уведомления', badge(2, '2 непрочитанных уведомления')) +
  navRow('decisions', 'Решения') +
  navRow('grid', 'Все проекты') +
  navRow('chart', 'Аналитика') +
  navRow('gauge', 'Лимиты');

function projectRows() {
  const row = (slug, n) =>
    `<div class="tc-list-row tc-list-row--inset"><a class="tc-list-row__surface" href="#" data-go="${st.stopped ? 'board-stopped' : 'idle'}"${st.screen === 'board' && slug === 'atlas' ? ' aria-current="page"' : ''}>
      <span class="tc-list-row__leading"></span>
      <span class="tc-list-row__text"><span class="tc-list-row__title">${slug}</span></span>
      ${n ? `<span class="tc-list-row__trailing">${badge(n, 'Ждут вас: ' + n)}</span>` : ''}</a></div>`;
  return `<p class="switcher__label tc-kicker" id="projects-label">Проекты</p>
    <div class="tc-list tc-list--plain switcher__list" aria-labelledby="projects-label">${row('atlas', 2)}${row('harbor', 1)}${row('storify', 0)}</div>`;
}

function sidebar() {
  return `<nav class="shell__sidebar" aria-label="Навигация">
    <p class="shell__brand">${icon('stack')}Консоль команды</p>
    <div class="tc-list tc-list--plain shell__top">${topRows()}</div>
    <div class="shell__projects">${projectRows()}</div>
    <div class="tc-list tc-list--plain shell__foot">
      <div class="tc-list-row"><button class="tc-list-row__surface" type="button" data-noop><span class="tc-list-row__leading">${icon('plus')}</span><span class="tc-list-row__text"><span class="tc-list-row__title">Добавить проект</span></span></button></div>
      ${navRow('settings', 'Настройки')}
    </div>
    <div class="tc-list tc-list--plain shell__stop">${stopRow('sidebar')}</div>
  </nav>`;
}

function topBar() {
  const title = st.screen === 'stop' ? 'Остановка работы' : 'atlas';
  // Project screens: New task and Commands are pinned, the rest folds into «Ещё» (#1423 S8). Cross-project screens:
  // the shell's bell and settings.
  const actions =
    st.screen === 'stop'
      ? `<button class="tc-icon-button" type="button" aria-label="Открыть уведомления">${icon('bell', 'lg')}</button><button class="tc-icon-button" type="button" aria-label="Настройки">${icon('settings', 'lg')}</button>`
      : `<button class="tc-icon-button" type="button" aria-label="Новая задача">${icon('plus', 'lg')}</button><button class="tc-icon-button" type="button" aria-label="Действия: atlas">${icon('sliders', 'lg')}</button><button class="tc-icon-button" type="button" aria-label="Ещё">${icon('more', 'lg')}</button>`;
  return `<header class="tc-top-bar shell__bar">
    <div class="tc-top-bar__title"><button class="shell__switch" type="button" aria-haspopup="dialog" aria-label="Выбрать проект" data-go="${st.stopped ? 'nav-stopped' : 'nav'}">
      <span class="shell__switch-name">${title}</span>${icon('chevron-down', 'sm')}</button></div>
    <span class="tc-top-bar__trailing">${actions}</span></header>`;
}

/* ---------------- the stopped banner, on every screen in the shell ---------------- */
function banner() {
  if (!st.stopped) return '';
  const text = phone
    ? `<b>Работа остановлена в ${AT}.</b>`
    : `<b>Работа остановлена в ${AT}.</b> Новые задания не начинаются, расписания пропускают запуски.`;
  const more = st.screen === 'stop' ? '' : `<div tc-banner-actions><a href="#" data-go="result">Подробнее</a></div>`;
  return `<div class="shell__stopped"><div class="tc-banner tc-banner--warning">${icon('stop').replace('class="tc-icon"', 'class="tc-icon" tc-banner-icon')}<p tc-banner-text>${text}</p>${more}</div></div>`;
}

/* ---------------- an ordinary screen: atlas › Доска ---------------- */
const REASON = 'Работа остановлена. Сначала возобновите её.';

function startButton(label, reasonId, primary = true) {
  if (!st.stopped) return `<button class="tc-button${primary ? ' tc-button--primary' : ''}" type="button">${icon('play', 'sm')}${label}</button>`;
  return `<div class="off-reason"><button class="tc-button tc-button--off" type="button" aria-disabled="true" aria-describedby="${reasonId}">${icon('play', 'sm')}${label}</button><p id="${reasonId}">${REASON}</p></div>`;
}

function task(n, title, kind) {
  return `<div class="tc-list-row"><a class="tc-list-row__surface" href="#" data-noop>
    <span class="tc-list-row__leading mono">#${n}</span>
    <span class="tc-list-row__text"><span class="tc-list-row__title">${title}</span><span class="tc-list-row__subtitle">${kind}</span></span></a></div>`;
}

function lanes() {
  const lane = (label, n, rows) =>
    `<section class="lane"><h3 class="lane__label tc-kicker">${label} <span>${n}</span></h3><div class="tc-list">${rows}</div></section>`;
  return `<div class="board__lanes">
    <div class="board__sprint"><h2>Спринт 14</h2>${chip('Демо 9 января · через 15 дней')}</div>
    ${lane('Одобрено', 1, task(218, 'Тёмная тема отчётов', 'Функция'))}
    ${lane('В работе', 2, task(209, 'Экспорт отчёта в PDF', 'Функция') + task(211, 'Платёжная форма', 'Функция'))}
    ${lane('Проверка', 2, task(212, 'Импорт CSV', 'Функция') + task(214, 'Фильтр по дате', 'Функция'))}
  </div>`;
}

function queue() {
  const row = (title, state, tone, line) =>
    `<div class="tc-list-row tc-list-row--start"><div class="tc-list-row__surface">
      <span class="tc-list-row__leading">${icon(state === 'В очереди' ? 'clock' : state === 'Выполняется' ? 'play' : 'x', 'sm')}</span>
      <span class="tc-list-row__text"><span class="tc-list-row__title job-row__title">${title}${chip(state, tone)}</span>
      <span class="tc-list-row__detail">${line}</span></span></div></div>`;
  const rows = st.stopped
    ? row('Слот разработки · atlas', 'В очереди', '', `<span class="held">${icon('hourglass', 'sm')}Ждёт: работа остановлена</span>`) +
      row('Задача разработчика · «Экспорт отчёта в PDF»', 'Отменён', '', `<span class="held">Отменено: работа остановлена в ${AT} · стоимость неизвестна</span>`)
    : row('Задача разработчика · «Экспорт отчёта в PDF»', 'Выполняется', 'accent', `<span class="held">mac-studio · идёт 12 мин</span>`) +
      row('Слот разработки · atlas', 'В очереди', '', `<span class="held">${icon('hourglass', 'sm')}Ждёт свободного места</span>`);
  return `<section class="panel" aria-labelledby="queue-h"><h2 class="panel__title" id="queue-h">Сейчас и в очереди</h2><div class="tc-list">${rows}</div></section>`;
}

function runPanels() {
  return `<section class="panel" aria-labelledby="run-h"><h2 class="panel__title" id="run-h">Запустить сейчас</h2>
      <div class="field-stub"><span>Что запустить</span><div>Слот разработки${icon('chevron-down', 'sm')}</div></div>
      ${startButton('Запустить', 'why-run')}</section>
    <section class="panel" aria-labelledby="team-h"><h2 class="panel__title" id="team-h">Команда</h2>
      <p class="panel__note">${st.stopped ? 'Работа в аккаунте остановлена. Текущий шаг отменён; прогон продолжится после возобновления.' : 'Прогон спринта: шаг 3 из 12.'}</p></section>`;
}

function board() {
  const side = phone ? '' : `<div class="board__side">${runPanels()}${queue()}</div>`;
  const phoneTop = phone ? `<div class="board__side">${runPanels()}${queue()}</div>` : '';
  const head = `<header class="space__head"><h1 class="space__title" tabindex="-1">atlas</h1>
    <div class="space__actions">
      <a class="tc-button tc-button--quiet" href="#" data-noop>${icon('settings', 'sm')}Настройки проекта</a>
      <a class="tc-button tc-button--quiet" href="#" data-noop>${icon('chart', 'sm')}Аналитика проекта</a>
      <button class="tc-button" type="button">${icon('search', 'sm')}Найти задачу<kbd class="tc-kbd" aria-hidden="true">/</kbd></button>
      <button class="tc-button" type="button">${icon('sliders', 'sm')}Действия<kbd class="tc-kbd" aria-hidden="true">K</kbd></button>
      <button class="tc-button tc-button--primary" type="button">${icon('plus', 'sm')}Новая задача</button>
    </div>
    <div class="space__tabs"><nav class="tc-tab-bar" aria-label="Разделы">${tabs('sm')}</nav></div></header>`;
  const bottom = phone ? `<nav class="tc-tab-bar tc-tab-bar--bottom" aria-label="Разделы">${tabs('lg')}</nav>` : '';
  return `<div class="space">${head}<div class="space__body"><div class="board">${phoneTop}${lanes()}${side}</div></div>${bottom}</div>`;
}

function tabs(size) {
  return [
    ['inbox', 'Вопросы'],
    ['chat', 'Чат'],
    ['board', 'Доска'],
    ['flag', 'До цели'],
    ['stack', 'Артефакты'],
    ['play', 'Демо'],
  ]
    .map(([ic, label]) => `<a class="tc-tab" href="#" data-noop${label === 'Доска' ? ' aria-current="page"' : ''}>${icon(ic, size)}${label}</a>`)
    .join('');
}

/* ---------------- the stop page ---------------- */
const HELP = `<details class="job__help"%OPEN%><summary>${icon('chevron-down', 'sm')}Что можно сделать</summary><ol>
  <li>Подождать. Как только компьютер выйдет на связь, задание прервётся само.</li>
  <li>Выключить компьютер или остановить на нём раннер. Задание прервётся вместе с ним. <a class="tc-link" href="#" data-noop>Как это сделать</a></li>
  <li>Отключить компьютер от аккаунта на странице «Раннеры». Его придётся подключать заново. <a class="tc-link" href="#" data-noop>Открыть раннеры${icon('chevron-right', 'sm')}</a></li></ol></details>`;

const ROWS = {
  online: {
    chip: chip('<span class="tc-chip__dot"></span>Ждём'),
    text: 'Задание отменено. Ждём ответа от mac-studio, обычно до минуты.',
    meta: 'Ревью · atlas · «Импорт CSV»',
    ic: 'clock',
  },
  offline: {
    chip: chip(`${icon('offline')}Не на связи`, 'warning'),
    text: 'mac-mini не на связи с 13:52. Задание на нём может ещё идти. Когда компьютер выйдет на связь, задание прервётся в течение минуты: доступ к консоли у него уже закрыт. Даже без сети раннер должен прервать его сам не позже 15:40.',
    meta: 'Разработка · atlas · «Платёжная форма»',
    ic: 'offline',
    help: 'runner',
  },
  actions: {
    chip: chip(`${icon('github')}GitHub`),
    text: 'Запуск в GitHub Actions: доступ к консоли закрыт. Сам запуск консоль не видит. Чтобы прервать его, отмените его в GitHub.',
    meta: 'Тестирование · atlas · «Фильтр по дате»',
    ic: 'github',
    help: 'actions',
  },
  ended0: {
    chip: chip(`${icon('check')}Завершено`, 'success'),
    text: 'mac-studio сообщил в 14:08: задание завершено.',
    meta: 'Ревью · atlas · «Импорт CSV»',
    ic: 'check',
  },
  ended1: {
    chip: chip(`${icon('check')}Завершено`, 'success'),
    text: 'mac-studio сообщил в 14:07: задание завершено.',
    meta: 'Разработка · atlas · «Экспорт отчёта в PDF»',
    ic: 'check',
  },
  ended2: {
    chip: chip(`${icon('check')}Завершено`, 'success'),
    text: 'mac-studio сообщил в 14:06: задание завершено.',
    meta: 'PM · atlas · чат',
    ic: 'check',
  },
  notStarted: {
    chip: chip('Отменено'),
    text: `Не успело начаться: отменено в ${AT}.`,
    meta: 'Разработка · atlas · «Тёмная тема отчётов»',
    ic: 'x',
  },
};

const keepNames = (text) => text.replace(/mac-(studio|mini)/g, '<span class="name">mac-$1</span>');

function jobRow(r) {
  const help =
    r.help === 'runner'
      ? HELP.replace('%OPEN%', st.helpOpen ? ' open' : '')
      : r.help === 'actions'
        ? `<a class="tc-link" href="#" data-noop>Открыть запуск в GitHub${icon('external', 'sm')}</a>`
        : '';
  return `<li class="tc-list-row tc-list-row--start job"><div class="tc-list-row__surface">
    <span class="tc-list-row__text"><span class="tc-list-row__title">${keepNames(r.text)}</span>
      <span class="tc-list-row__subtitle">${r.meta} · Стоимость неизвестна</span>
      ${help ? `<span class="tc-list-row__detail">${help}</span>` : ''}</span>
    <span class="tc-list-row__trailing" aria-hidden="true">${r.chip}</span></div></li>`;
}

const group = (hid, title, rows) =>
  rows.length
    ? `<section class="stop__group" aria-labelledby="${hid}"><h2 class="stop__group-title" id="${hid}">${title}</h2><ul class="tc-list">${rows.map(jobRow).join('')}</ul></section>`
    : '';

function stopPage() {
  const resumed = st.page === 'resumed';
  const heading = resumed ? 'Работа возобновлена' : 'Работа остановлена';
  const who = resumed ? 'Возобновили вы в 14:40.' : `Остановили вы, сегодня в ${AT}.`;
  // One sentence per count, each kept whole when the line wraps (spec block 3; the words are the spec's).
  const summary = (resumed
    ? ['Отменено заданий: 6.', 'Завершились: 3.', 'Ждём ответа: 1.', 'В GitHub Actions: 1.', 'Не успели начаться: 1.']
    : ['Отменено заданий: 6.', 'Завершились: 2.', 'Ждём ответа: 2.', 'В GitHub Actions: 1.', 'Не успели начаться: 1.'])
    .map((part) => `<span class="stop__count">${part}</span>`)
    .join(' ');
  const cant = `<section class="panel" aria-labelledby="cant-h"><h2 class="panel__title" id="cant-h">Консоль не может остановить</h2>
    <p class="panel__note">storify: проект на GitHub-трекере. Сессии в claude.ai, которые уже шли, консоль остановить не может. Остановите их в claude.ai. Новые запуски из консоли выключены.</p>
    <div><a class="tc-link" href="#" data-noop>Открыть claude.ai${icon('external', 'sm')}</a></div></section>`;
  const held = resumed
    ? ''
    : `<section class="panel" aria-labelledby="held-h"><h2 class="panel__title" id="held-h">Пока работа остановлена</h2><ul class="bullets">
      <li>В очереди ждут: 5 заданий. Начнутся после возобновления.</li><li>Расписания пропускают запуски. Сами расписания не выключены.</li>
      <li>Запуск вручную и запуск команды выключены.</li><li>Сообщения PM сохраняются. Он ответит после возобновления.</li></ul></section>`;
  const resume = resumed
    ? ''
    : `<section class="panel" aria-labelledby="resume-h" id="resume"><h2 class="panel__title" id="resume-h">Возобновить работу</h2><ul class="bullets">
      <li>Возобновится: задания из очереди, прогоны команды со следующего шага, расписания, запуск вручную, ответы PM.</li>
      <li>Останется как есть: проекты на паузе, остановка по бюджету, выключенные расписания, прогоны, которые ждут вашего ответа.</li>
      <li>Отменённые задания не перезапустятся. Запустите их заново, если они нужны.</li></ul>
      <div class="resume__action"><button class="tc-button" type="button" data-go="resume-sheet" aria-label="Возобновить работу в аккаунте «${ACC}»">Возобновить работу…</button></div></section>`;
  return `<div class="tc-page tc-page--read stop">
    <header class="stop__head"><h1 class="stop__title" tabindex="-1" id="stop-h">${heading}</h1><p class="stop__who">${who}</p></header>
    <p class="stop__summary" role="status" aria-live="polite">${summary}</p>
    ${group('wait-h', 'Ждём ответа', resumed ? [ROWS.offline] : [ROWS.online, ROWS.offline])}
    ${group('gha-h', 'В GitHub Actions', [ROWS.actions])}
    ${group('ended-h', 'Завершились', resumed ? [ROWS.ended0, ROWS.ended1, ROWS.ended2] : [ROWS.ended1, ROWS.ended2])}
    ${group('ns-h', 'Не успели начаться', [ROWS.notStarted])}
    ${cant}${held}${resume}
  </div>`;
}

/* ---------------- sheets: ConfirmDialog in the Sheet frame ---------------- */
const STOP_ITEMS = [
  '<b>Остановится:</b> идущие задания отменятся, их доступ к консоли закроется сразу. На компьютерах, которые на связи, они прервутся в течение минуты. Новые задания не начнутся, расписания пропустят запуски.',
  '<b>Может пропасть:</b> несохранённая работа идущих заданий. То, что не отправлено в GitHub, удалится с компьютера.',
  '<b>Сохранится:</b> задачи, комментарии, PR и всё, что уже отправлено в GitHub. Решения, ответы и правка задач продолжат работать.',
  '<b>Не остановится:</b> сессии в claude.ai, которые уже идут в проектах на GitHub-трекере: storify. Новые из консоли не запустятся.',
];

function frame({ title, body, primary, secondary, role = 'alertdialog' }) {
  // The frame's footer order (#282): the phone stacks the primary over the secondary; the dialog puts it on the right.
  const foot = phone ? [primary, secondary] : [secondary, primary];
  return `<div class="tc-scrim"></div><div class="tc-sheet" role="${role}" aria-modal="true" aria-labelledby="sheet-h">
    <div class="tc-sheet__grab" aria-hidden="true"></div>
    <div class="tc-sheet__head"><h2 class="tc-sheet__title" id="sheet-h" tabindex="-1">${title}</h2>
      <button class="tc-icon-button" type="button" aria-label="Закрыть" data-go="${st.stopped ? 'result' : 'idle'}">${icon('x', 'lg')}</button></div>
    <div class="tc-sheet__body" tabindex="0">${body}</div>
    <div class="tc-sheet__foot">${foot.filter(Boolean).join('')}</div></div>`;
}

function stopSheet(kind) {
  const busy = kind === 'stopping';
  const lines = {
    'err-offline': ['error', 'alert', 'Нет сети. Ничего не остановлено. Попробуйте, когда связь вернётся, или остановите с другого устройства.'],
    checking: ['caution', 'spin', 'Проверяем, остановилась ли работа…'],
    'err-not-stopped': ['error', 'alert', 'Работа не остановлена: консоль не приняла запрос. Повторите, это безопасно.'],
    'err-unknown': ['caution', 'alert', 'Не знаем, остановилась ли работа: связь прервалась. Нажмите ещё раз. Если работа уже остановлена, повтор ничего не изменит.'],
  };
  const line = lines[kind];
  const msg = line
    ? `<p class="tc-confirm__${line[0]}" role="${kind === 'checking' ? 'status' : 'alert'}">${line[1] === 'spin' ? '<span class="tc-spinner" aria-hidden="true"></span>' : icon('alert', 'sm')}${line[2]}</p>`
    : '';
  const label = { 'err-offline': 'Повторить', 'err-not-stopped': 'Повторить' }[kind] || 'Остановить всё';
  let primary = `<button class="tc-button tc-button--danger" type="button" data-go="result">${label}</button>`;
  if (busy) primary = `<button class="tc-button tc-button--danger tc-button--loading" type="button" aria-disabled="true" aria-busy="true"><span class="tc-spinner" aria-hidden="true"></span>Останавливаем…</button>`;
  // While re-reading there is no button to press (spec: "busy, no button"); Cancel stays, held like the busy state.
  if (kind === 'checking') primary = '';
  const held = busy || kind === 'checking';
  const secondary = `<button class="tc-button" type="button"${held ? ' aria-disabled="true"' : ' data-go="idle"'}>Не останавливать</button>`;
  const body = `<div class="tc-confirm__body"><ul class="tc-confirm__items">${STOP_ITEMS.map((i) => `<li>${i}</li>`).join('')}</ul>
    <p class="tc-confirm__note">Возобновить работу можно в любой момент, отдельной кнопкой на странице остановки.</p>${msg}</div>`;
  return frame({ title: 'Остановить всю работу?', body, primary, secondary });
}

function resumeSheet() {
  const items = [
    '<b>Начнут выполняться:</b> 5 заданий из очереди. Продолжит прогон: atlas. PM ответит на 2 сообщения.',
    '<b>Не включится:</b> пауза проекта storify, остановка по бюджету в harbor. Расписание atlas остаётся выключенным.',
    'mac-mini ещё не ответил. Его задание отменено и не продолжится. Когда компьютер выйдет на связь, он прервёт его и сможет взять новое.',
  ];
  const body = `<div class="tc-confirm__body"><ul class="tc-confirm__items">${items.map((i) => `<li>${i}</li>`).join('')}</ul></div>`;
  return frame({
    title: `Возобновить работу в аккаунте «${ACC}»?`,
    body,
    primary: `<button class="tc-button tc-button--primary" type="button" data-go="resumed">Возобновить</button>`,
    secondary: `<button class="tc-button" type="button" data-go="resume">Отмена</button>`,
  });
}

function navSheet() {
  const body = `<div class="navsheet">
    <div class="tc-list tc-list--plain shell__top" aria-label="Навигация">${topRows()}</div>
    <div class="tc-list tc-list--plain navsheet__stop">${stopRow('sheet')}</div>
    <div class="navsheet__projects">${projectRows()}</div></div>`;
  return `<div class="tc-scrim"></div><div class="tc-sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-h">
    <div class="tc-sheet__grab" aria-hidden="true"></div>
    <div class="tc-sheet__head"><h2 class="tc-sheet__title" id="sheet-h" tabindex="-1">Меню</h2>
      <button class="tc-icon-button" type="button" aria-label="Закрыть" data-go="${st.stopped ? 'board-stopped' : 'idle'}">${icon('x', 'lg')}</button></div>
    <div class="tc-sheet__body">${body}</div>
    <div class="tc-sheet__foot">
      <button class="tc-button tc-button--primary tc-button--block" type="button">${icon('plus')}Добавить проект</button>
      <button class="tc-button tc-button--quiet tc-button--block" type="button">${icon('settings')}Настройки</button></div></div>`;
}

function overlay() {
  if (st.nav) return phone ? navSheet() : '';
  if (!st.sheet) return '';
  return st.sheet === 'resume' ? resumeSheet() : stopSheet(st.sheet);
}

/* ---------------- boot ---------------- */
function go(next) {
  const params = new URLSearchParams(location.search);
  Object.entries(next).forEach(([k, v]) => (v ? params.set(k, v) : params.delete(k)));
  location.search = params.toString();
}

const sizes = { phone: [390, 844], phone320: [320, 700], mac: [1280, 820] };
const want = sizes[device];
// &frame=1 forces the frame: a headless capture of a scrolled top-level page draws blank, a scrolled frame does not.
const mismatch =
  want && (q.get('frame') === '1' || (device === 'mac' ? innerWidth < 900 : Math.abs(innerWidth - want[0]) > 40));
if (mismatch) {
  // The asked device differs from this window: show it in a frame of its size, so its media queries apply.
  const inner = new URLSearchParams(location.search);
  inner.delete('device');
  inner.delete('frame');
  inner.set('shot', '1');
  const h = Number(q.get('fh')) || want[1];
  // With &shot=1 the frame sits bare at the top, centred, so a capture can crop it exactly (headless windows are ≥ 500 px).
  root.innerHTML = isShot
    ? `<iframe class="mock-bare" title="#1559, ${device}" src="?${inner}" width="${want[0]}" height="${h}"></iframe>`
    : `<div class="mock-frame"><iframe title="#1559, ${device}" src="?${inner}" width="${want[0]}" height="${h}"></iframe></div>`;
  addEventListener('message', (event) => {
    if (event.data && event.data.audit) {
      const pre = document.createElement('pre');
      pre.id = 'audit';
      pre.textContent = event.data.audit;
      document.body.append(pre);
    }
  });
} else {
  const content = st.screen === 'stop' ? stopPage() : board();
  const mainBanner = banner();
  root.innerHTML = `<div class="shell">${sidebarShown ? sidebar() : topBar()}
    <main id="tc-main" class="shell__main tc-page-grid" tabindex="-1">${mainBanner}${content}</main></div>${overlay()}`;
  document.title = `#1559 Остановить всё · ${st.label}`;

  const target = q.get('at') || st.at;
  if (target) {
    const el = document.getElementById(target);
    // Mac: the section under the banner; phone: the section's top near the top of the screen.
    if (el) scrollTo(0, el.getBoundingClientRect().top + scrollY - (phone ? 120 : 220));
  }
  // page-scroll-lock.ts: the page under an open sheet stops scrolling. Headless captures draw a locked, scrolled
  // page blank, so a capture of a scrolled page leaves the lock off.
  if ((st.sheet || (st.nav && phone)) && !(isShot && target)) document.documentElement.classList.add('is-locked');
  // sheet-container.ts: the footer casts the paper shadow while content is hidden under it (#352).
  const sheetBody = document.querySelector('.tc-sheet__body');
  if (sheetBody && sheetBody.scrollHeight > sheetBody.clientHeight + 1) {
    document.querySelector('.tc-sheet__foot')?.classList.add('tc-sheet__foot--lifted');
  }

  root.addEventListener('click', (event) => {
    const t = event.target.closest('[data-go], [data-noop]');
    if (!t) return;
    event.preventDefault();
    if (t.dataset.go) go({ state: t.dataset.go, at: '' });
  });
}

if (!isShot && !mismatch) {
  const bar = document.createElement('div');
  bar.className = 'mock-toolbar';
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  bar.innerHTML = `<select aria-label="Состояние" data-k="state">${Object.entries(S).map(([k, v]) => opt(k, v.label, id)).join('')}</select>
    <select aria-label="Тема" data-k="theme">${opt('', 'Тема устройства', theme || '')}${opt('light', 'День', theme)}${opt('dark', 'Ночь', theme)}</select>
    <select aria-label="Устройство" data-k="device">${opt('', 'Это окно', device || '')}${opt('mac', 'Mac 1280', device)}${opt('phone', 'Телефон 390', device)}${opt('phone320', 'Телефон 320', device)}</select>`;
  document.body.append(bar);
  bar.addEventListener('change', (event) => go({ [event.target.dataset.k]: event.target.value }));
}

/* ---------------- audit: text contrast (WCAG 2.x) and horizontal overflow, read by the capture script ---------------- */
if (q.get('audit') === '1' && !mismatch) {
  const parse = (c) => {
    let m = c.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    }
    m = c.match(/color\(srgb ([^)]+)\)/);
    if (m) {
      const p = m[1].split(/[ /]+/).filter(Boolean).map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1];
    }
    return null;
  };
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    return [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a);
  };
  const lum = (c) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  const bgOf = (el) => {
    const layers = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 1) break;
      }
    }
    let acc = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i -= 1) acc = over(layers[i], acc);
    return acc;
  };
  const modal = document.querySelector('.tc-sheet');
  const scope = modal || document.getElementById('root');
  const results = [];
  scope.querySelectorAll('*').forEach((el) => {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own || el.closest('.tc-sr-only, [hidden], details:not([open]) > ol')) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    if (!fg) return;
    const bg = bgOf(el);
    const value = ratio(over(fg, bg), bg);
    results.push({ text: el.textContent.trim().slice(0, 40), value: Math.round(value * 100) / 100 });
  });
  results.sort((a, b) => a.value - b.value);
  const wide = [];
  document.querySelectorAll('#root *').forEach((el) => {
    if (el.closest('.tc-sr-only, .tc-tab-bar:not(.tc-tab-bar--bottom), svg')) return;
    const r = el.getBoundingClientRect();
    if (r.width && r.right > document.documentElement.clientWidth + 1) wide.push(el.className || el.tagName);
  });
  const report = {
    state: id,
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    overflowing: [...new Set(wide)].slice(0, 10),
    lowest: results.slice(0, 5),
    below45: results.filter((x) => x.value < 4.5),
    count: results.length,
  };
  if (parent !== window) parent.postMessage({ audit: JSON.stringify(report) }, '*');
  else {
    const pre = document.createElement('pre');
    pre.id = 'audit';
    pre.textContent = JSON.stringify(report);
    document.body.append(pre);
  }
}
