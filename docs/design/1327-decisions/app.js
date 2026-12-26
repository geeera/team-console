// #1327 «Решения» static mock. ?s=<screen>&t=light|dark&shot=1. Copy is the UX spec's (§14), ru, formal «вы».
'use strict';

const GLYPHS = {
  inbox: 'M3 13l2.5-8h13L21 13M3 13v6h18v-6M3 13h5l1.5 3h5L16 13h5',
  bell: 'M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 20.5a2 2 0 004 0',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chart: 'M3 20h18M6 20v-7M12 20V5M18 20v-10',
  gauge: 'M3.5 17.5a8.5 8.5 0 0117 0M12 17.5l4-5M3.5 20.5h17',
  // New (#1327): a decided page — a sheet with a folded corner and a tick. Not `inbox` (Ждут вас), not `bell`.
  decisions: 'M6 3.5h8.5L18 7v13.5H6zM14.5 3.5V7H18M9 13.5l2 2 4-4.5',
  stack: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  plus: 'M12 5v14M5 12h14',
  settings:
    'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  search: 'M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15zM21 21l-5-5',
  x: 'M6 6l12 12M18 6L6 18',
  refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5V9H15',
  clock: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 7.5V12l3 2',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9L2.7 17.2A2 2 0 004.4 20h15.2a2 2 0 001.7-2.8L13.7 3.9a2 2 0 00-3.4 0z',
  offline: 'M2 8.5a15 15 0 0120 0M5.5 12a10 10 0 0113 0M9 15.5a5 5 0 016 0M12 19v.5M3 3l18 18',
  lock: 'M7 10.5h10a2 2 0 012 2V18a2 2 0 01-2 2H7a2 2 0 01-2-2v-5.5a2 2 0 012-2zM8.5 10.5V8a3.5 3.5 0 017 0v2.5',
  pause: 'M9 6v12M15 6v12',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  'chevron-right': 'M9 6l6 6-6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  github:
    'M15 22v-4a3.5 3.5 0 00-1-2.5c3-.3 6-1.5 6-6.5a5 5 0 00-1.4-3.5 4.6 4.6 0 00-.1-3.5s-1.1-.3-3.5 1.3a12 12 0 00-6 0C6.6 1.7 5.5 2 5.5 2a4.6 4.6 0 00-.1 3.5A5 5 0 004 9c0 5 3 6.2 6 6.5a3.5 3.5 0 00-1 2.5v4M9 18c-4.5 1.5-4.5-2.5-6-3',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  'eye-off':
    'M3 3l18 18M10.6 6.2A9 9 0 0112 6c4.6 0 8 4 9 6a15 15 0 01-2.6 3.3M6.5 7.6C4.6 9 3.5 10.8 3 12c1 2 4.4 6 9 6 1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 004.2 4.2',
};

const icon = (name, sm = false) =>
  `<span class="tc-icon${sm ? ' tc-icon--sm' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="${GLYPHS[name]}"/></svg></span>`;
const chip = (text, tone = '', ic = '') => `<span class="tc-chip${tone ? ' tc-chip--' + tone : ''}">${ic ? icon(ic, true) : ''}${text}</span>`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SEP = '<span class="entry__sep" aria-hidden="true">·</span>';
const ext = '<span aria-hidden="true">↗</span><span class="tc-sr-only"> (откроется в новой вкладке)</span>';

/* Plain text in; the stored redaction mark and search hits are the only markup added (UX §4.6, §5.1). */
let HL = null;
function txt(s) {
  let out = esc(s).replace(/\[redacted:[a-z-]+\]/g, '\u0000');
  if (HL) out = out.replace(HL, (m) => `<mark>${m}</mark>`);
  return out.replace(/\u0000/g, '<span class="redacted"><span aria-hidden="true">[секрет скрыт]</span><span class="tc-sr-only">секрет скрыт</span></span>');
}

const COMMAND = {
  approve: ['Одобрено', 'success'],
  reject: ['Отклонено', 'danger'],
  go: ['Проводим', 'accent'],
  'no-go': ['Переносим', 'warning'],
  done: ['Готово', ''],
  override: ['В обход проверок', 'warning'],
  resume: ['Возобновлено', 'accent'],
};
const KIND = { scope: 'объём', design: 'дизайн', money: 'деньги', access: 'доступы', release: 'релиз', legal: 'юридическое', none: 'без вида' };

/* ---------------- shell ---------------- */
function shell(content, { account = 'owner', title = 'Решения' } = {}) {
  const nav =
    account === 'owner'
      ? [
          ['inbox', 'Ждут вас', 3],
          ['bell', 'Уведомления', 1],
          ['decisions', 'Решения', null, true],
          ['grid', 'Все проекты'],
          ['chart', 'Аналитика'],
          ['gauge', 'Лимиты'],
        ]
      : [
          ['inbox', 'Ждут вас', 1],
          ['decisions', 'Решения', null, true],
          ['grid', 'Все проекты'],
          ['chart', 'Аналитика'],
        ];
  const rows = nav
    .map(
      ([ic, label, count, current]) =>
        `<a class="nav__row" href="#"${current ? ' aria-current="page"' : ''}>${icon(ic)}${label}${count ? `<span class="nav__count">${count}</span>` : ''}</a>`,
    )
    .join('');
  const projects = (account === 'owner' ? ['team-console', 'billing', 'storify'] : ['billing'])
    .map((p) => `<a class="nav__row nav__project" href="#">${p}</a>`)
    .join('');
  return `<div class="shell">
  <nav class="shell__sidebar" aria-label="Разделы">
    <p class="shell__brand">${icon('stack')}Консоль команды <span class="shell__env">Local</span></p>
    <div class="nav">${rows}</div>
    <p class="nav__group tc-kicker">Проекты</p>
    <div class="nav">${projects}</div>
    <div class="nav shell__foot">
      ${account === 'owner' ? `<a class="nav__row" href="#">${icon('plus')}Добавить проект</a>` : ''}
      <a class="nav__row" href="#">${icon('settings')}Настройки</a>
    </div>
  </nav>
  <div class="shell__main">
    <header class="topbar">
      <button class="topbar__title" type="button">${title} ${icon('chevron-down', true)}</button>
      <a class="topbar__btn" href="#" aria-label="Настройки">${icon('settings')}</a>
    </header>
    <main class="page tc-page-grid" id="main"><div class="col">${content}</div></main>
  </div>
</div>`;
}

function pageHead({ member = false, busy = false, updated = '14:05' } = {}) {
  return `<header class="page__head">
  <div class="page__titles">
    <h1 class="page__title" tabindex="-1">Решения</h1>
    <p class="page__lead">${member ? 'Решения владельца по вашим проектам.' : 'Всё, что вы решили, с вашими словами и тем, из чего выбирали.'}</p>
  </div>
  <p class="page__updated">${busy ? '<span class="tc-skeleton" style="width:var(--space-16);height:var(--space-3)"></span>' : `Обновлено в ${updated}`}</p>
</header>`;
}

const importBanner = (running) =>
  `<div class="tc-banner tc-banner--info">${icon(running ? 'refresh' : 'github', true)}<span class="tc-banner__text">${
    running ? 'Переносим прежние решения: прочитано 1&nbsp;240' : 'Прежние решения с GitHub ещё не перенесены.'
  }</span><a class="tc-link" href="?s=import-start">${running ? 'Открыть' : 'Перенести'}</a></div>`;

/* ---------------- search + filters ---------------- */
function controls({ q = '', project = 'Все проекты', epic = 'Все эпики', kind = 'Все виды', count = null, busy = false, item = null, kinds = null, failed = false, focus = false } = {}) {
  const sel = (label, value) =>
    `<label class="tc-field"><span class="tc-field__label">${label}</span><select class="tc-input"><option>${value}</option></select></label>`;
  const active = q || project !== 'Все проекты' || epic !== 'Все эпики' || kind !== 'Все виды' || item;
  const state = active
    ? `<div class="filters__state">${
        busy
          ? `<span class="filters__count filters__count--busy"><span class="tc-spinner" aria-hidden="true"></span>Ищем…</span>`
          : count === null
            ? ''
            : `<span class="filters__count" aria-hidden="true">Найдено: ${count}</span>`
      }${item ? `<span class="item-chip">Только ${item}<button type="button" aria-label="Показать все решения проекта">${icon('x', true)}</button></span>` : ''}<button class="tc-button tc-button--quiet tc-button--sm" type="button">Сбросить фильтры</button></div>`
    : '';
  return `<search class="find" aria-label="Поиск по решениям">
  <label class="tc-field"><span class="tc-field__label">Поиск по решениям</span>
    <span class="find__field"${focus ? ' data-focus' : ''}>${icon('search', true)}<input class="find__input" type="search" enterkeyhint="search" value="${esc(q)}" aria-describedby="find-hint" />${
      q ? `<button class="find__clear" type="button" aria-label="Очистить поиск">${icon('x', true)}</button>` : ''
    }</span>
    <span class="tc-field__hint" id="find-hint">Слова, вопросы, варианты, название или номер задачи. Ищет по-русски и по-английски, в любой форме слова.</span>
  </label>
  ${failed ? `<p class="find__failed">${icon('alert', true)}Поиск не удался. <button class="tc-button tc-button--sm" type="button">Повторить</button></p>` : ''}
  <div class="filters">${sel('Проект', project)}${sel('Эпик', epic)}${sel('Вид', kinds ?? kind)}</div>
  ${state}
  <p class="tc-sr-only" role="status">${count !== null && !busy ? `Найдено: ${count}` : ''}</p>
</search>`;
}

/* ---------------- an entry ---------------- */
function questionsCompact(qs) {
  return `<div class="qs">${qs
    .map((q) => {
      const o = q.options.find((x) => x.l === q.chosen);
      const asRec = q.chosen === q.rec;
      return `<div class="q"><p class="q__text"><span class="q__num">Вопрос ${q.n}.</span> <span dir="auto">${txt(q.text)}</span></p>
<p class="q__choice"><span>→ <span class="q__letter">(${q.chosen})</span> <span dir="auto">${txt(o.t)}</span></span><span class="q__rec${asRec ? '' : ' q__rec--changed'}">· ${asRec ? 'как рекомендовали' : `рекомендовали (${q.rec})`}</span></p></div>`;
    })
    .join('')}</div>`;
}

function optionsFull(qs) {
  return qs
    .map(
      (q) => `<div class="oq"><p class="oq__text"><span class="oq__num">Вопрос ${q.n}.</span> <span dir="auto">${txt(q.text)}</span></p>
<div class="oq__options">${q.options
        .map(
          (o) =>
            `<p class="opt${o.l === q.rec ? ' opt--recommended' : ''}${o.l === q.chosen ? ' opt--chosen' : ''}"><span class="opt__letter">(${o.l})</span><span dir="auto">${txt(o.t)}</span>${
              o.l === q.rec ? chip('Рекомендуем', 'accent') : ''
            }${o.l === q.chosen ? chip('Выбрано', 'success', 'check') : ''}</p>`,
        )
        .join('')}</div></div>`,
    )
    .join('');
}

function entry(e, { member = false } = {}) {
  const [cmdWord, cmdTone] = COMMAND[e.command];
  const kinds = (e.kinds ?? []).map((k) => chip(KIND[k])).join('');
  const marks = `${e.imported ? chip('импорт', 'leaf') : ''}${e.replaced ? chip('Заменено', 'warning') : ''}`;
  const titleId = `t-${e.id}`;
  const title = e.title
    ? `<a href="#"${e.onGitHub ? ' target="_blank"' : ''}><span dir="auto">${txt(e.title)}</span>${e.onGitHub ? '<span class="tc-sr-only"> (откроется в новой вкладке)</span>' : ''}</a>`
    : `<span class="entry__title-gone">${e.key}</span>`;
  const verdict = `<p class="verdict">${chip(cmdWord, cmdTone)}${
    e.receipt ? `<span class="${e.receipt.startsWith('Изменено') ? 'verdict__changed' : ''}">${e.receipt}</span>` : ''
  }</p>`;
  const words = e.words
    ? `<div class="words"><p class="words__label">${member ? 'Слова владельца' : 'Ваши слова'}</p><blockquote dir="auto">${txt(e.words)}</blockquote></div>`
    : '';
  const note = e.note ? `<p class="note">Пояснение: <span dir="auto">${txt(e.note)}</span></p>` : '';
  let qs = '';
  if (e.questions) {
    const small = e.questions.length === 1 && e.questions[0].options.length <= 3;
    qs = small
      ? `<div class="allopts__body">${optionsFull(e.questions)}</div>`
      : `${questionsCompact(e.questions)}<details class="allopts"${e.open ? ' open' : ''}><summary><span class="allopts__closed">${icon('chevron-right', true)}</span><span class="allopts__open">${icon('chevron-down', true)}</span>Все варианты</summary><div class="allopts__body">${optionsFull(e.questions)}</div></details>`;
  }
  const by = e.approver ? `Решил: ${e.approver}, approver` : 'Решил: владелец';
  const who = `<p class="who">${by} · ${e.via}${e.imported ? '<span class="who__import">Перенесено с GitHub. Только история: ничего не разрешает.</span>' : ''}</p>`;
  let rep = '';
  if (e.replaced) {
    rep = e.replaced.hidden
      ? `<p class="replaced">${icon('eye-off', true)}Заменено более поздним решением владельца.</p>`
      : `<p class="replaced">${e.replaced.reversed ? 'Отменено владельцем:' : 'Заменено'} <a class="tc-link" href="?s=pair">решением от ${e.replaced.date}: «${txt(e.replaced.words)}» →</a></p>`;
  }
  if (e.replaces) rep += `<p class="replaced replaced--replaces">Заменяет <a class="tc-link" href="?s=pair">решение от ${e.replaces} →</a></p>`;
  const links = [];
  if (e.title && !e.onGitHub) links.push(`<a class="tc-link" href="#">Открыть ${e.key}</a>`);
  if (e.title && e.onGitHub) links.push(`<a class="tc-link" href="#">Открыть ${e.key} на GitHub ${ext}</a>`);
  if (!e.title) links.push(`<span class="links__gone">Задача недоступна</span>`);
  if (e.comment !== false) links.push(`<a class="tc-link" href="#">Комментарий на GitHub ${ext}</a>`);
  if (e.pr) links.push(`<a class="tc-link" href="#">Пул-реквест ${ext}</a>`);
  const foot = !member && !e.replaced && e.canMark !== false ? `<div class="entry__foot"><button class="tc-button tc-button--quiet tc-button--sm" type="button">Отметить как заменённое</button></div>` : '';
  return `<article class="entry${e.replaced ? ' entry--replaced' : ''}${e.arrival ? ' tc-arrival' : ''}" aria-labelledby="${titleId}">
  <h3 class="entry__title" id="${titleId}" tabindex="-1">${title}</h3>
  <p class="entry__meta"><time class="entry__time">${e.time}</time>${SEP}<span>${e.project}</span>${SEP}<span class="entry__id">${e.key}</span>${kinds}${marks}</p>
  <div class="entry__body">${verdict}${words}${note}${qs}${who}${rep}<p class="links">${links.join('')}</p>${foot}</div>
</article>`;
}

const day = (title, entries, opts) => `<section class="day" aria-labelledby="d-${title}"><h2 class="day__title" id="d-${title}">${title}</h2>${entries.map((e) => entry(e, opts)).join('')}</section>`;
const more = (shown = 'Показано: 50 из 214') => `<div class="more"><button class="tc-button" type="button">Показать ещё</button><span aria-hidden="true">${shown}</span></div>`;

/* ---------------- fixtures ---------------- */
const Q_STORAGE = [
  {
    n: 1,
    text: 'Какое хранилище берём для артефактов?',
    rec: 'a',
    chosen: 'a',
    options: [
      { l: 'a', t: 'Cloudflare R2, бесплатно до 10 ГБ' },
      { l: 'b', t: 'Свой SeaweedFS на сервере' },
      { l: 'c', t: 'Оставить S3, как сейчас' },
    ],
  },
  {
    n: 2,
    text: 'Кто может отвечать с телефона?',
    rec: 'a',
    chosen: 'b',
    options: [
      { l: 'a', t: 'Только владелец' },
      { l: 'b', t: 'Владелец и approver' },
    ],
  },
];

const E = {
  storage: {
    id: 'storage',
    time: '14:32',
    project: 'team-console',
    key: 'TC-1323',
    kinds: ['scope'],
    title: 'Хранилище для артефактов и ответы с телефона',
    command: 'approve',
    receipt: 'Изменено: вопрос 2 — (b)',
    words: 'Ответить так. Давайте сначала без approver на релизах, только объём и дизайн.',
    questions: Q_STORAGE,
    via: 'в консоли',
    replaces: '3 дек',
  },
  pay: {
    id: 'pay',
    time: '09:10',
    project: 'billing',
    key: '#88',
    kinds: ['design'],
    title: 'Экран оплаты',
    onGitHub: true,
    command: 'approve',
    receipt: 'Как рекомендовано',
    questions: [
      {
        n: 1,
        text: 'Какой вариант экрана оплаты берём?',
        rec: 'a',
        chosen: 'a',
        options: [
          { l: 'a', t: 'Одна колонка: сумма, карта, кнопка' },
          { l: 'b', t: 'Две колонки со сводкой заказа справа' },
        ],
      },
    ],
    via: 'с телефона',
  },
  limits: {
    id: 'limits',
    time: '18:47',
    project: 'team-console',
    key: 'TC-1326',
    kinds: ['money'],
    title: '«Лимиты»: сколько сессий запускать сразу',
    command: 'approve',
    words: 'Да, но кнопку назовите «Открыть бюджет».',
    note: 'Every owner question on this issue is answered with the PM\'s recommended option.',
    via: 'в чате хаба',
    pr: true,
  },
  builds: {
    id: 'builds',
    time: '10:05',
    project: 'team-console',
    key: '#780',
    kinds: ['none'],
    imported: true,
    title: 'Где хранить сборки',
    onGitHub: true,
    command: 'approve',
    words: 'берём [redacted:github-token] пока на S3, потом посмотрим',
    note: 'Every owner question on this issue is answered with the PM\'s recommended option; the scope is approved.',
    via: 'импорт с GitHub',
    replaced: { date: '11 дек', words: 'Ответить так. Давайте сначала без approver…' },
  },
  legacy: {
    id: 'legacy',
    time: '16:20',
    project: 'storify',
    key: '#412',
    imported: true,
    title: null,
    command: 'no-go',
    words: 'до понедельника',
    via: 'импорт с GitHub',
  },
  done: {
    id: 'done',
    time: '11:02',
    project: 'storify',
    key: 'ST-57',
    kinds: ['release'],
    title: 'Выкатить 2.4 в магазин',
    command: 'done',
    via: 'в консоли',
    comment: false,
  },
  literal: {
    id: 'literal',
    time: '12:40',
    project: 'team-console',
    key: 'TC-1290',
    kinds: ['scope'],
    title: 'Текст как есть: <b>x</b> и **x**',
    command: 'reject',
    words: 'Не так. Смотрите <b>x</b>, **x** и https://example.com/spec — это просто текст.',
    via: 'на GitHub',
  },
};

/* ---------------- screens ---------------- */
const cap = (title, note = '') => `<p class="frame__cap"><b>${title}</b>${note}</p>`;
const sk = (w, h = 'var(--space-4)') => `<span class="tc-skeleton" style="width:${w};height:${h}"></span>`;

function candidates({ picked = 'c1', sending = false } = {}) {
  const cand = (id, line, words) =>
    `<label class="cand"><input type="radio" name="later"${picked === id ? ' checked' : ''}${sending ? ' disabled' : ''} /><span class="cand__text"><span class="cand__line">${line}</span><span class="cand__words" dir="auto">${words}</span></span></label>`;
  return `<label class="tc-field"><span class="tc-field__label">Найти более позднее решение</span><span class="find__field">${icon('search', true)}<input class="find__input" type="search" /></span></label>
<fieldset class="cands"><legend class="tc-sr-only">Более поздние решения</legend>
  <p class="cands__group" aria-hidden="true">По этой же задаче</p>
  ${cand('c0', '11 дек · #780 · Одобрено', '«Перенесли в R2, S3 больше не нужен»')}
  <p class="cands__group" aria-hidden="true">Другие решения проекта</p>
  ${cand('c1', '11 дек · TC-1323 · Одобрено · Изменено: вопрос 2 — (b)', '«Ответить так. Давайте сначала без approver на релизах, только объём и дизайн.»')}
  ${cand('c2', '10 дек · TC-1326 · Одобрено', '«Да, но кнопку назовите «Открыть бюджет».»')}
  ${cand('c3', '8 дек · TC-1301 · Проводим', '«Как рекомендовано»')}
</fieldset>`;
}

let sheetSeq = 0;
function sheet({ body, foot = 'pick', inline = false, picked = 'c1', sending = false }) {
  const footer =
    foot === 'pick'
      ? `<div class="sheet__foot"><p class="sheet__confirm">Оба решения останутся в журнале и будут ссылаться друг на друга. Отметку нельзя снять.</p>
  <div class="sheet__actions"><button class="tc-button" type="button">Отмена</button><button class="tc-button tc-button--primary" type="button"${picked ? '' : ' aria-disabled="true" aria-describedby="pick-hint"'}>${sending ? '<span class="tc-spinner" aria-hidden="true"></span>' : ''}Отметить</button></div>
  ${picked ? '' : '<p class="sheet__hint" id="pick-hint">Выберите решение</p>'}</div>`
      : foot === 'retry'
        ? `<div class="sheet__foot"><div class="sheet__actions"><button class="tc-button" type="button">Отмена</button><button class="tc-button tc-button--primary" type="button">${icon('refresh', true)}Повторить</button></div></div>`
        : `<div class="sheet__foot"><div class="sheet__actions"><button class="tc-button" type="button">Закрыть</button></div></div>`;
  const id = `sh-${++sheetSeq}`;
  return `<section class="sheet${inline ? ' sheet--inline' : ''}" role="${inline ? 'group' : 'dialog'}"${inline ? '' : ' aria-modal="true"'} aria-labelledby="${id}">
  <span class="sheet__grab" aria-hidden="true"></span>
  <div class="sheet__head"><h2 class="sheet__title" tabindex="-1" id="${id}">Каким решением заменено?</h2><p class="sheet__sub">Решение от 3 дек · #780 · «берём [секрет скрыт] пока на S3, потом…»</p></div>
  <div class="sheet__body">${body}</div>
  ${footer}
</section>`;
}

const listOwner = () => `${day('Сегодня', [E.storage, E.pay])}${day('Вчера', [E.limits])}${day('3 декабря', [E.builds])}${day('28 ноября 2025', [E.legacy])}${more()}`;

const SCREENS = {
  list: {
    title: 'Список: владелец',
    render: () => shell(`${pageHead()}${importBanner()}${controls()}<div class="log">${listOwner()}</div>`),
  },
  entries: {
    title: 'Записи: импорт, старые и неполные, простые',
    render: () =>
      shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Импорт из чата хаба (head-only)', ' — слова, «Пояснение», «импорт» словом и строка «только история»; вопросов нет — блока нет')}${entry(E.builds)}</div>
  <div class="frame">${cap('Старый ответ (legacy answerComment) без названия задачи', ' — нет вида, нет вопросов, задача недоступна: строки просто нет, пустых подписей нет')}${entry(E.legacy)}</div>
  <div class="frame">${cap('Простое «Готово» без слов', ' — только слово решения, кто и где')}${entry(E.done)}</div>
  <div class="frame">${cap('«Все варианты» открыто', ' — «Рекомендуем» и «Выбрано» — две отдельные метки словами, не только цветом')}${entry({ ...E.storage, open: true, replaces: null })}</div>
  <div class="frame">${cap('Текст как есть', ' — HTML, markdown и ссылки в словах не исполняются и не становятся ссылками')}${entry(E.literal)}</div>
  <div class="frame">${cap('После #1328: решение approver, отменённое владельцем')}${entry({ ...E.pay, id: 'appr', approver: 'Илья', via: 'в консоли', replaced: { date: '11 дек', words: 'Две колонки, как у конкурентов', reversed: true }, onGitHub: true })}</div>
</div>`),
  },
  search: {
    title: 'Поиск: есть результаты',
    render: () => {
      HL = /хранилищ[а-яё]*|S3/gi;
      const out = shell(
        `${pageHead()}${controls({ q: 'хранилище', count: 3, focus: true })}<div class="log">${day('Сегодня', [{ ...E.storage, open: true }])}${day('3 декабря', [E.builds])}${day('2 ноября', [
          {
            id: 's3',
            time: '15:12',
            project: 'storify',
            key: 'ST-31',
            kinds: ['scope'],
            title: 'Хранилища для фото пользователей',
            command: 'go',
            words: 'Проводим, но лимит 5 ГБ на пользователя.',
            via: 'на GitHub',
          },
        ])}</div>`,
      );
      HL = null;
      return out;
    },
  },
  'no-results': {
    title: 'Поиск: ничего не нашлось',
    render: () =>
      shell(`${pageHead()}${controls({ q: 'seaweed', kind: 'деньги', count: 0 })}
<div class="tc-status-card"><div class="tc-state-block">${icon('search')}<h2 class="tc-state-block__title">Ничего не нашлось</h2><p class="tc-state-block__body">Проверьте написание или уберите часть фильтров. Ищем по словам, вопросам, вариантам и названиям задач.</p><button class="tc-button" type="button">Сбросить фильтры</button></div></div>`),
  },
  filters: {
    title: 'Фильтры: проект, эпик, вид и одна задача',
    render: () =>
      shell(`${pageHead()}${controls({ project: 'team-console', epic: 'TC-1300 Решения владельца', kind: 'объём', count: 2, item: 'TC-1323' })}
<div class="log">${day('Сегодня', [E.storage])}${day('6 декабря', [
        {
          id: 'f2',
          time: '13:30',
          project: 'team-console',
          key: 'TC-1323',
          kinds: ['scope'],
          title: 'Хранилище для артефактов и ответы с телефона',
          command: 'reject',
          words: 'Сначала посчитайте цену R2 на наш объём.',
          via: 'с телефона',
        },
      ])}</div>
<div class="gallery"><div class="frame">${cap('Список «Эпик» (родной select)', ' — с выбранным проектом только его эпики; без проекта — группы по проектам')}
<div class="panel" style="max-width:var(--menu-w)"><div class="cands">
  <p class="cands__group">Все проекты</p><p class="oq__text">Все эпики</p><p class="oq__text">Без эпика</p>
  <p class="cands__group">team-console</p><p class="oq__text">TC-1300 Решения владельца</p><p class="oq__text">TC-1320 Лимиты и стоимость</p>
  <p class="cands__group">billing</p><p class="oq__text">#70 Оплата картой</p>
</div></div>
<p class="frame__cap">Смена проекта на «billing» сбрасывает эпик в «Все эпики» и говорит: «Фильтр эпика сброшен.»</p></div>
<div class="frame">${cap('Идёт чтение', ' — список остаётся, приглушён, aria-busy; вместо числа «Ищем…»')}${controls({ project: 'team-console', count: 2, busy: true })}</div></div>`),
  },
  member: {
    title: 'Участник: только объём и дизайн его проектов',
    render: () =>
      shell(
        `${pageHead({ member: true })}${controls({ project: 'billing' })}
<div class="log">${day('Сегодня', [E.pay], { member: true })}${day('5 декабря', [
          {
            id: 'm2',
            time: '17:55',
            project: 'billing',
            key: '#81',
            kinds: ['scope'],
            title: 'Возвраты в первой версии',
            onGitHub: true,
            command: 'approve',
            words: 'Возвраты — только вручную, через поддержку.',
            via: 'на GitHub',
            replaced: { hidden: true },
          },
        ], { member: true })}</div>
<p class="frame__cap">Записи о деньгах, доступах, релизах, юридическом и без вида участнику не видны совсем: их нет в списке, в счётчиках и в «Вид». «Отметить как заменённое» и перенос — только у владельца.</p>`,
        { account: 'member' },
      ),
  },
  replace: {
    title: '«Заменено»: выбор более позднего решения',
    render: () =>
      shell(`${pageHead()}${controls()}<div class="log">${day('3 декабря', [{ ...E.builds, replaced: null }])}</div>`) +
      `<div class="tc-scrim"></div>${sheet({ body: candidates() })}`,
  },
  'replace-states': {
    title: '«Заменено»: состояния окна',
    render: () =>
      shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Ничего не выбрано', ' — «Отметить» недоступна, подсказка «Выберите решение»')}${sheet({ inline: true, body: candidates({ picked: null }), picked: null })}</div>
  <div class="frame">${cap('Загрузка кандидатов')}${sheet({ inline: true, body: `${sk('100%', 'var(--control-h)')}${sk('100%', 'calc(var(--space-12) + var(--space-2))')}${sk('100%', 'calc(var(--space-12) + var(--space-2))')}${sk('100%', 'calc(var(--space-12) + var(--space-2))')}`, foot: 'close' })}</div>
  <div class="frame">${cap('Более поздних решений нет')}${sheet({ inline: true, body: `<div class="sheet-msg"><p>Более поздних решений по этому проекту нет. Сначала ответьте на новый вопрос — потом отметьте старое решение.</p></div>`, foot: 'close' })}</div>
  <div class="frame">${cap('409 · уже отмечено', ' — список за окном перечитывается')}${sheet({ inline: true, body: `<div class="sheet-msg sheet-msg--warning" role="alert"><p class="sheet-msg__title">${icon('alert', true)}Это решение уже отмечено как заменённое.</p><a class="tc-link" href="?s=pair">Заменено решением от 11 дек →</a></div>`, foot: 'close' })}</div>
  <div class="frame">${cap('422 · решение не позже', ' — выбор снят')}${sheet({ inline: true, body: `<div class="sheet-msg sheet-msg--danger" role="alert"><p class="sheet-msg__title">${icon('alert', true)}Можно выбрать только решение, принятое позже.</p></div>${candidates({ picked: null })}`, picked: null })}</div>
  <div class="frame">${cap('Нет сети / 5xx', ' — выбор сохранён, «Повторить» шлёт тот же запрос')}${sheet({ inline: true, body: `<div class="sheet-msg sheet-msg--danger" role="alert"><p class="sheet-msg__title">${icon('offline', true)}Нет связи</p><p>Ответ не отправлен. Проверьте связь и повторите.</p></div>${candidates({ picked: 'c1' })}`, foot: 'retry' })}</div>
</div>`),
  },
  pair: {
    title: '«Заменено»: связанная пара',
    render: () =>
      shell(`${pageHead()}
<p class="tc-sr-only" role="status">Решение от 3 декабря отмечено как заменённое.</p>
<div class="gallery">
  <div class="frame">${cap('Более раннее', ' — пунктирный край, «Заменено» словом, ссылка на замену; фокус пришёл по ссылке — кольцо прибытия')}${entry({ ...E.builds, arrival: true })}</div>
  <div class="frame">${cap('Более позднее', ' — «Заменяет решение от 3 дек →»')}${entry(E.storage)}</div>
  <div class="frame">${cap('Участник, замена ему не видна', ' — метка без ссылки, даты и текста')}${entry({ ...E.builds, kinds: ['scope'], imported: false, via: 'на GitHub', replaced: { hidden: true } }, { member: true })}</div>
</div>`),
  },
  'import-start': {
    title: 'Перенос: начало',
    render: () =>
      shell(`<header class="page__head"><div class="page__titles"><h1 class="page__title" tabindex="-1">Перенос прежних решений</h1><p class="page__lead">Консоль прочитает ваши ответы в комментариях GitHub и добавит их в журнал. Это делается один раз; повторный запуск ничего не задвоит.</p></div></header>
<section class="panel" aria-labelledby="i-what"><h2 class="panel__title" id="i-what">Что перенесём</h2>
<div class="facts">
  <p class="fact"><span class="fact__mark fact__mark--accent">${icon('github', true)}</span><span><b>Читаем</b>Комментарии вашего аккаунта GitHub (geeera) в задачах и пул-реквестах подключённых проектов, где первая строка — ваш ответ: <code>/approve</code>, <code>/reject</code>, go / no-go и другие.</span></p>
  <p class="fact"><span class="fact__mark">${icon('eye-off', true)}</span><span><b>Пропускаем</b>Комментарии других авторов, изменённые после публикации, ответы внутри цитат и блоков кода, повторные ответы на тот же вопрос, а также решения, которые есть только в чате хаба.</span></p>
  <p class="fact"><span class="fact__mark fact__mark--warning">${icon('lock', true)}</span><span><b>Что это значит</b>Перенесённые решения — только история: они ничего не разрешают и не запускают работу.</span></p>
</div></section>
<section class="panel" aria-labelledby="i-proj"><h2 class="panel__title" id="i-proj">Проекты</h2>
<ul class="check-list">
  <li><label class="check-row"><input type="checkbox" checked /><span class="check-row__text"><span class="check-row__title">team-console</span><span class="check-row__detail">geeera/team-console</span></span></label></li>
  <li><label class="check-row"><input type="checkbox" checked /><span class="check-row__text"><span class="check-row__title">billing</span><span class="check-row__detail">geeera/billing</span></span></label></li>
  <li><label class="check-row"><input type="checkbox" checked /><span class="check-row__text"><span class="check-row__title">site</span><span class="check-row__detail">geeera/site</span></span></label></li>
  <li><p class="check-row check-row--fixed"><span class="check-row__text"><span class="check-row__title">storify</span><span class="check-row__detail">решения уже в консоли, переносить не нужно</span></span></p></li>
</ul>
<div class="actions"><button class="tc-button tc-button--primary" type="button">Начать перенос</button><a class="tc-button tc-button--quiet" href="?s=list">Отмена</a></div></section>`),
  },
  'import-progress': {
    title: 'Перенос: идёт, пауза, остановлен',
    render: () => {
      const row = (name, state, tone, counts, extra = '', meter = null, muted = false) =>
        `<li class="iprow${muted ? ' iprow--muted' : ''}"><span class="iprow__name">${name}</span><div class="iprow__main"><p class="iprow__state">${chip(state, tone)}</p>${counts ? `<p class="iprow__counts">${counts}</p>` : ''}${
          meter !== null ? `<span class="tc-meter" aria-hidden="true"><span class="tc-meter__fill" style="width:${meter}%"></span></span>` : ''
        }${extra}</div></li>`;
      const c = (r, i, s) => `Прочитано комментариев: <span class="num">${r}</span> · Перенесено решений: <span class="num">${i}</span> · Пропущено: <span class="num">${s}</span>`;
      return shell(`<header class="page__head"><div class="page__titles"><h1 class="page__title" tabindex="-1">Перенос прежних решений</h1><p class="page__lead">Можно закрыть страницу: перенос продолжится.</p></div></header>
<section class="panel" aria-labelledby="p-t" aria-busy="true"><h2 class="panel__title" id="p-t" tabindex="-1">Переносим</h2>
<p class="overall__line">Прочитано <span class="num">1&nbsp;240</span> · перенесено <span class="num">86</span> · пропущено <span class="num">1&nbsp;154</span></p>
<ul class="iprows">
  ${row('team-console', 'Готово', 'success', c('900', '70', '830'))}
  ${row('billing', 'Пауза', 'warning', c('340', '16', '324'), `<p class="iprow__note">Пауза: GitHub ограничил запросы. Продолжим сами в 15:40.</p>`, 38)}
  ${row('site', 'Остановлено', 'danger', c('0', '0', '0'), `<p class="iprow__note">Остановлено: нет доступа к репозиторию geeera/site. Уже перенесённое сохранено.</p><div class="actions"><button class="tc-button tc-button--primary tc-button--sm" type="button">Продолжить</button><a class="tc-link" href="#">Проверить подключение GitHub</a></div>`)}
  ${row('docs', 'Читаем', 'accent', c('120', '4', '116'), '')}
  ${row('blog', 'В очереди', '', '')}
</ul>
<div class="actions"><button class="tc-button" type="button">${icon('pause', true)}Остановить</button></div>
<p class="tc-sr-only" role="status">Пауза: GitHub ограничил запросы. Продолжим сами в 15:40.</p></section>
<div class="gallery"><div class="frame">${cap('На странице «Решения», пока идёт перенос', ' — уже перенесённое видно сразу')}${importBanner(true)}</div>
<div class="frame">${cap('После паузы, если вкладка спала')}<p class="iprow__note">Пауза: GitHub ограничил запросы. Продолжим сами в 15:40. <button class="tc-button tc-button--quiet tc-button--sm" type="button">Продолжить сейчас</button></p></div></div>`);
    },
  },
  'import-done': {
    title: 'Перенос: готово',
    render: () =>
      shell(`<header class="page__head"><div class="page__titles"><h1 class="page__title">Перенос прежних решений</h1></div></header>
<section class="panel"><div class="tc-state-block"><span class="done-seal">${icon('check')}</span><h2 class="tc-state-block__title" tabindex="-1">Готово: перенесено 86 решений</h2><p class="tc-state-block__body">Прочитано комментариев: 1&nbsp;240. Пропущено: 1&nbsp;154.</p><a class="tc-button tc-button--primary" href="?s=list">Открыть решения</a></div>
<table class="skip-table"><caption class="tc-sr-only">Пропущено по причинам</caption><thead><tr><th scope="col">Пропущено</th><th scope="col">Сколько</th></tr></thead><tbody>
<tr><td>Другой автор</td><td>1&nbsp;087</td></tr>
<tr><td>Не ответ владельца</td><td>41</td></tr>
<tr><td>Уже есть в журнале</td><td>12</td></tr>
<tr><td>В цитате или коде</td><td>7</td></tr>
<tr><td><details class="allopts" open><summary><span class="allopts__closed">${icon('chevron-right', true)}</span><span class="allopts__open">${icon('chevron-down', true)}</span>Изменён после публикации</summary><ul class="skip-links">${['TC-1120 · 14 ноя', 'TC-1088 · 2 ноя', '#640 · 21 окт', '#612 · 18 окт']
        .map((x) => `<li><a class="tc-link" href="#">${x} ${ext}</a></li>`)
        .join('')}</ul></details></td><td>4</td></tr>
<tr><td><details class="allopts"><summary><span class="allopts__closed">${icon('chevron-right', true)}</span><span class="allopts__open">${icon('chevron-down', true)}</span>Не разобран · Показать комментарии (3)</summary></details></td><td>3</td></tr>
</tbody></table>
<p class="iprow__note">Добавили проект после переноса? <button class="tc-button tc-button--sm" type="button">Перенести docs</button></p></section>`),
  },
  loading: {
    title: 'Загрузка',
    render: () => {
      const skel = `<div class="entry entry--skeleton" aria-hidden="true">${sk('40%', 'var(--space-3)')}${sk('70%', 'var(--space-5)')}${sk('30%')}${sk('100%', 'var(--space-12)')}${sk('55%', 'var(--space-3)')}</div>`;
      return shell(`${pageHead({ busy: true })}<p class="tc-sr-only" role="status">Загружаем решения…</p>${controls()}<div class="log" aria-busy="true"><div class="day">${sk('var(--stat-min-w)', 'var(--space-3)')}${skel}${skel}${skel}</div></div>`);
    },
  },
  empty: {
    title: 'Пусто: три варианта',
    render: () =>
      shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Владелец, перенос не сделан')}<div class="tc-status-card"><div class="tc-state-block">${icon('decisions')}<h2 class="tc-state-block__title">Здесь будут ваши решения</h2><p class="tc-state-block__body">Каждый ваш ответ команде — в консоли, на GitHub или с телефона — появится здесь со словами и вариантами. Прежние ответы можно перенести с GitHub.</p><a class="tc-button tc-button--primary" href="?s=import-start">Перенести прежние решения</a></div></div></div>
  <div class="frame">${cap('Владелец, перенос сделан')}<div class="tc-status-card"><div class="tc-state-block">${icon('decisions')}<h2 class="tc-state-block__title">Решений пока нет</h2><p class="tc-state-block__body">Ответьте на вопрос в «Ждут вас» — он появится здесь.</p><a class="tc-link" href="#">Открыть «Ждут вас»</a></div></div></div>
  <div class="frame">${cap('Участник')}<div class="tc-status-card"><div class="tc-state-block">${icon('decisions')}<h2 class="tc-state-block__title">По вашим проектам решений пока нет</h2><p class="tc-state-block__body">Здесь появятся решения владельца об объёме работ и дизайне ваших проектов.</p></div></div></div>
</div>`),
  },
  errors: {
    title: 'Ошибки: загрузка, нет сети, устарело, поиск, нет доступа',
    render: () =>
      shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Список не загрузился')}<div class="tc-status-card"><div class="tc-state-block">${icon('alert')}<h2 class="tc-state-block__title">Не удалось загрузить решения</h2><p class="tc-state-block__body">Попробуйте ещё раз через минуту.</p><button class="tc-button" type="button">${icon('refresh', true)}Повторить</button></div></div></div>
  <div class="frame">${cap('Нет сети')}<div class="tc-status-card"><div class="tc-state-block">${icon('offline')}<h2 class="tc-state-block__title">Не удалось загрузить решения</h2><p class="tc-state-block__body">Нет связи. Решения появятся, когда связь вернётся.</p><button class="tc-button" type="button">${icon('refresh', true)}Повторить</button></div></div></div>
  <div class="frame">${cap('Не удалось обновить', ' — список остаётся')}<div class="tc-banner tc-banner--warning" role="alert">${icon('alert', true)}<span class="tc-banner__text">Не удалось обновить. Показан список на 14:05.</span><button class="tc-button tc-button--sm" type="button">Повторить</button></div></div>
  <div class="frame">${cap('Поиск не удался', ' — прежний список остаётся, число очищено')}${controls({ q: 'бюджет', failed: true })}</div>
  <div class="frame">${cap('Нет доступа ни к одному проекту (403)')}<div class="tc-status-card"><div class="tc-state-block">${icon('lock')}<h2 class="tc-state-block__title">Решения недоступны</h2><p class="tc-state-block__body">У вас нет доступа ни к одному проекту этого аккаунта.</p></div></div></div>
  <div class="frame">${cap('Участник открыл /decisions/import')}<div class="tc-status-card"><div class="tc-state-block">${icon('lock')}<h2 class="tc-state-block__title">Перенос прежних решений</h2><p class="tc-state-block__body">Перенос доступен только владельцу аккаунта.</p></div></div></div>
</div>`),
  },
};

/* ---------------- boot ---------------- */
const q = new URLSearchParams(location.search);
const s = q.get('s');
const theme = q.get('t') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = theme;
if (q.get('motion') === 'reduce') document.documentElement.dataset.motion = 'reduce';
const root = document.getElementById('root');

if (s && SCREENS[s]) {
  root.innerHTML = SCREENS[s].render();
  document.title = `#1327 · ${SCREENS[s].title}`;
} else {
  root.innerHTML = `<main class="page"><h1 class="page__title">#1327 «Решения» — макет</h1>
  <p class="page__lead">Статичный макет для одобрения. Тема и экран — в панели справа сверху. Ширина: Mac — окно ≥ 1024 px, телефон — 390 px.</p>
  <ul class="index">${Object.entries(SCREENS)
    .map(([k, v]) => `<li><a class="tc-link" href="?s=${k}&t=light">${v.title}</a> · <a class="tc-link" href="?s=${k}&t=dark">ночь</a></li>`)
    .join('')}</ul></main>`;
}

if (!q.get('shot')) {
  const bar = document.createElement('div');
  bar.className = 'mock-toolbar';
  bar.innerHTML = `<select aria-label="Экран">${['', ...Object.keys(SCREENS)].map((k) => `<option value="${k}"${k === (s ?? '') ? ' selected' : ''}>${k ? SCREENS[k].title : 'Все экраны'}</option>`).join('')}</select>
  <button class="tc-button tc-button--sm" type="button" data-t>${theme === 'dark' ? 'День' : 'Ночь'}</button>`;
  document.body.append(bar);
  const go = (next) => {
    const p = new URLSearchParams(location.search);
    Object.entries(next).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    location.search = p.toString();
  };
  bar.querySelector('select').addEventListener('change', (e) => go({ s: e.target.value }));
  bar.querySelector('[data-t]').addEventListener('click', () => go({ t: theme === 'dark' ? 'light' : 'dark' }));
}
