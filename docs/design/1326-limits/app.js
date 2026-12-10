// #1326 «Лимиты» static mock. ?s=<screen>&t=light|dark&shot=1. Copy is the UX spec's (§15), ru, formal «вы».
'use strict';

const GLYPHS = {
  inbox: 'M3 13l2.5-8h13L21 13M3 13v6h18v-6M3 13h5l1.5 3h5L16 13h5',
  bell: 'M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 20.5a2 2 0 004 0',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chart: 'M3 20h18M6 20v-7M12 20V5M18 20v-10',
  // New (#1326): a dial over a baseline; `chart` stays Analytics.
  gauge: 'M3.5 17.5a8.5 8.5 0 0117 0M12 17.5l4-5M3.5 20.5h17',
  // New (#1326): the held-job line.
  hourglass: 'M7 3.5h10M7 20.5h10M8 3.5v3.2l4 5.3-4 5.3v3.2M16 3.5v3.2L12 12l4 5.3v3.2',
  stack: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M6 12h12',
  settings:
    'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5V9H15',
  clock: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 7.5V12l3 2',
  key: 'M8 18.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM10.5 12.5l8-8M16 7l2.5 2.5M14 9l2 2',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9L2.7 17.2A2 2 0 004.4 20h15.2a2 2 0 001.7-2.8L13.7 3.9a2 2 0 00-3.4 0z',
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17v.5',
  offline: 'M2 8.5a15 15 0 0120 0M5.5 12a10 10 0 0113 0M9 15.5a5 5 0 016 0M12 19v.5M3 3l18 18',
  lock: 'M7 10.5h10a2 2 0 012 2V18a2 2 0 01-2 2H7a2 2 0 01-2-2v-5.5a2 2 0 012-2zM8.5 10.5V8a3.5 3.5 0 017 0v2.5',
  pause: 'M9 6v12M15 6v12',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  'chevron-right': 'M9 6l6 6-6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  play: 'M7 4l12 8-12 8z',
};

const icon = (name, sm = false) =>
  `<span class="tc-icon${sm ? ' tc-icon--sm' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="${GLYPHS[name]}"/></svg></span>`;

const usd = (n) => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD' }).format(n);
const chip = (text, tone = '', dot = false) =>
  `<span class="tc-chip${tone ? ' tc-chip--' + tone : ''}">${dot ? '<span class="tc-chip__dot"></span>' : ''}${text}</span>`;

const STATE = {
  ok: { word: 'В норме', tone: 'success', meter: '' },
  warn: { word: 'Близко к лимиту', tone: 'warning', meter: 'warning' },
  rejected: { word: 'Лимит исчерпан', tone: 'danger', meter: 'danger' },
  unknown: { word: 'Нет данных', tone: '', meter: '' },
  stale: { word: 'Устарело', tone: '', meter: '' },
};

/* ---------------- shell ---------------- */
function shell(content, { account = 'owner' } = {}) {
  const nav = [
    ['inbox', 'Ждут вас', account === 'owner' ? 3 : 1],
    ['bell', 'Уведомления'],
    ['grid', 'Все проекты'],
    ['chart', 'Аналитика'],
    ['gauge', 'Лимиты', null, true],
  ];
  const rows = nav
    .map(
      ([ic, label, count, current]) =>
        `<a class="nav__row" href="#"${current ? ' aria-current="page"' : ''}>${icon(ic)}${label}${count ? `<span class="nav__count">${count}</span>` : ''}</a>`,
    )
    .join('');
  const projects = (account === 'owner' ? ['team-console', 'storify'] : ['ilya-tools'])
    .map((p) => `<a class="nav__row nav__project" href="#">${p}</a>`)
    .join('');
  return `<div class="shell">
  <nav class="shell__sidebar" aria-label="Разделы">
    <p class="shell__brand">${icon('stack')}Консоль команды <span class="shell__env">Local</span></p>
    <div class="nav">${rows}</div>
    <p class="nav__group tc-kicker">Проекты</p>
    <div class="nav">${projects}</div>
    <div class="nav shell__foot">
      <a class="nav__row" href="#">${icon('plus')}Добавить проект</a>
      <a class="nav__row" href="#">${icon('settings')}Настройки</a>
    </div>
  </nav>
  <div class="shell__main">
    <header class="topbar">
      <button class="topbar__title" type="button">Лимиты ${icon('chevron-down', true)}</button>
      <a class="topbar__btn" href="#" aria-label="Настройки">${icon('settings')}</a>
    </header>
    <main class="page tc-page-grid" id="main">${content}</main>
  </div>
</div>`;
}

function pageHead({ updated = '14:05', busy = false } = {}) {
  return `<header class="page__head">
  <div class="page__titles">
    <h1 class="page__title" tabindex="-1">Лимиты</h1>
    <p class="page__lead">Сколько из подписки занято, когда сброс и сколько сессий команда запускает сразу.</p>
  </div>
  <p class="page__updated">${busy ? '<span class="tc-skeleton" style="width:var(--space-16);height:var(--space-3)"></span>' : `Обновлено в ${updated}`}
    <button class="tc-button tc-button--sm" type="button">${icon('refresh', true)}Обновить</button></p>
</header>`;
}

/* ---------------- hero ---------------- */
function hero(h) {
  const tile = (cls, label, value, sub, quiet) =>
    `<div class="hero__tile hero__tile--${cls}"><dd class="hero__value${quiet ? ' hero__value--quiet' : ''}">${value}</dd><dt class="hero__label">${label}</dt>${sub ? `<dd class="hero__sub">${sub}</dd>` : '<dd class="hero__sub">&nbsp;</dd>'}</div>`;
  return `<section class="tc-monitor tc-night" aria-labelledby="hero-t">
  <div class="hero__top"><h2 class="hero__name" id="hero-t"><span class="tc-live-dot"></span>Лимиты сейчас</h2><span class="hero__caption">${h.caption ?? 'по данным раннеров'}</span></div>
  <dl class="hero__tiles">
    ${tile('now', 'Сейчас одновременно', h.now, h.nowSub)}
    ${tile('running', 'Идёт', h.running, '')}
    ${tile('held', 'Ждут лимита', h.held, h.heldSub, h.held === 'нет')}
    ${tile('reset', 'Ближайший сброс', h.reset, h.resetSub, h.reset === 'неизвестно')}
  </dl>
</section>`;
}

/* ---------------- runner card ---------------- */
function windowRow(w, i) {
  const st = STATE[w.state];
  const hasPct = typeof w.pct === 'number';
  const meter = hasPct
    ? `<span class="tc-meter${st.meter ? ' tc-meter--' + st.meter : ''} win__meter" aria-hidden="true"><span class="tc-meter__fill tc-meter__fill--appear" style="--i:${i};width:${Math.min(w.pct, 100)}%"></span></span>`
    : `<span class="win__meter win__track-unknown" aria-hidden="true"></span>`;
  const pct = hasPct ? `${w.pct}&nbsp;%` : '—';
  const sr = hasPct
    ? `${w.label}: занято ${w.pct} %, ${st.word.toLowerCase()}, ${w.reset ?? ''}.`
    : `${w.label}: ${st.word.toLowerCase()}${w.reset ? ', ' + w.reset : ''}. ${w.sub ?? ''}`;
  return `<li class="win${hasPct ? '' : ' win--nopct'}" aria-label="${sr}">
    <span class="win__label">${w.label}</span>${meter}
    <span class="win__pct" aria-hidden="true">${pct}</span>
    <span class="win__state">${chip(st.word, st.tone)}</span>
    <span class="win__sub">${[w.reset, w.sub ? `<em>${w.sub}</em>` : ''].filter(Boolean).join(' · ')}</span>
  </li>`;
}

// The phone draws the chart on a narrower canvas so its labels stay at the token size.
const PHONE = matchMedia('(max-width: 519.98px)').matches;
const DAYS = ['пт', 'сб', 'вс', 'пн', 'вт', 'ср', 'чт'];

function trendLines(r) {
  const W = PHONE ? 300 : 440, H = PHONE ? 110 : 120, L = 8, R = 64, T = 10, B = 22;
  const xw = (W - L - R) / 6;
  const x = (i) => L + i * xw;
  const y = (v) => T + (H - T - B) * (1 - Math.min(v, 100) / 100);
  const segs = (key) => {
    const out = [];
    let cur = [];
    r.trend.forEach((d, i) => {
      if (d[key] == null) {
        if (cur.length) out.push(cur);
        cur = [];
      } else cur.push([x(i), y(d[key])]);
    });
    if (cur.length) out.push(cur);
    return out;
  };
  const path = (key, cls) =>
    segs(key)
      .map((s) =>
        s.length === 1
          ? `<circle class="trend__dot--${cls}" cx="${s[0][0]}" cy="${s[0][1]}" r="3"/>`
          : `<path class="trend__line trend__line--${cls}" d="M${s.map((p) => p.join(',')).join('L')}"/>` +
            s.map((p) => `<circle class="trend__dot--${cls}" cx="${p[0]}" cy="${p[1]}" r="2.5"/>`).join(''),
      )
      .join('');
  const last = r.trend.length - 1;
  const gaps = r.trend
    .map((d, i) =>
      d.five == null && d.week == null
        ? `<rect class="trend__gap" x="${x(i) - xw / 2 + 4}" y="${T}" width="${xw - 8}" height="${H - T - B}" rx="3"/><text class="trend__gap-word" x="${x(i)}" y="${T + (H - T - B) / 2 + 4}" text-anchor="middle">нет</text>`
        : '',
    )
    .join('');
  const grid = [0, 50, 100].map((v) => `<line class="trend__grid" x1="${L}" x2="${W - R + 8}" y1="${y(v)}" y2="${y(v)}"/>`).join('');
  const axis = DAYS.map((d, i) => `<text class="trend__axis" x="${x(i)}" y="${H - 4}" text-anchor="middle">${d}</text>`).join('');
  // Direct labels at the line ends; nudged apart when the two ends are closer than one label line.
  let y5 = y(r.trend[last].five) + 4, yw = y(r.trend[last].week) + 4;
  if (Math.abs(y5 - yw) < 13) { const mid = (y5 + yw) / 2; const up = y5 <= yw; y5 = mid + (up ? -7 : 7); yw = mid + (up ? 7 : -7); }
  const ends = `<text class="trend__end trend__end--five" x="${x(last) + 8}" y="${y5}">5 часов</text><text class="trend__end trend__end--week" x="${x(last) + 8}" y="${yw}">Неделя</text>`;
  const pct = [0, 50, 100].map((v) => `<text class="trend__axis" x="${W - R + 12 + 30}" y="${y(v) + 4}" text-anchor="end" opacity="0">${v}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${r.trendSr}">${grid}${gaps}${path('week', 'week')}${path('five', 'five')}${ends}${axis}${pct}</svg>`;
}

function trendBars(r) {
  const W = PHONE ? 300 : 440, H = PHONE ? 110 : 120, L = 4, T = 16, B = 22;
  const xw = (W - L * 2) / 7;
  const max = Math.max(...r.spendTrend);
  const bars = r.spendTrend
    .map((v, i) => {
      const h = ((H - T - B) * v) / max;
      return `<rect class="trend__bar" x="${L + i * xw + 6}" y="${H - B - h}" width="${xw - 12}" height="${h}" rx="2"/><text class="trend__bar-value" x="${L + i * xw + xw / 2}" y="${H - B - h - 4}" text-anchor="middle">${String(v).replace('.', ',')}</text>`;
    })
    .join('');
  const axis = DAYS.map((d, i) => `<text class="trend__axis" x="${L + i * xw + xw / 2}" y="${H - 4}" text-anchor="middle">${d}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${r.trendSr}">${bars}${axis}</svg>`;
}

function strip(r) {
  const WORD = { ok: 'в норме', warn: 'близко к лимиту', rejected: 'лимит исчерпан', none: 'нет данных' };
  return `<div class="strip" role="list" aria-label="Худшее состояние по дням">${r.strip
    .map(
      (s, i) =>
        `<span class="strip__cell" role="listitem" aria-label="${DAYS[i]}: ${WORD[s]}"><span class="strip__mark strip__mark--${s}"></span><span aria-hidden="true">${DAYS[i]}</span></span>`,
    )
    .join('')}</div>
  <p class="strip__legend" aria-hidden="true"><span><span class="strip__mark strip__mark--ok"></span>в норме</span><span><span class="strip__mark strip__mark--warn"></span>близко к лимиту</span><span><span class="strip__mark strip__mark--rejected"></span>исчерпан</span><span><span class="strip__mark strip__mark--none"></span>нет данных</span></p>`;
}

function trendTable(r) {
  const WORD = { ok: 'В норме', warn: 'Близко к лимиту', rejected: 'Лимит исчерпан', none: 'нет данных' };
  const rows = r.trend
    .map((d, i) => {
      const worst = r.strip ? WORD[r.strip[i]] : d.five == null ? 'нет данных' : d.five >= 90 ? 'Близко к лимиту' : 'В норме';
      const c = (v) => (v == null ? '<td class="muted">нет данных</td>' : `<td class="num">${v} %</td>`);
      return `<tr><td>${DAYS[i]}</td>${c(d.five)}${c(d.week)}<td>${worst}</td></tr>`;
    })
    .join('');
  return `<table class="table"><thead><tr><th>День</th><th>5 часов</th><th>Неделя</th><th>Худшее состояние</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function trend(r) {
  if (r.kind === 'api') {
    return `<div class="trend"><div class="trend__head"><span class="tc-kicker">7 дней · расходы по дням</span><button class="tc-button tc-button--quiet tc-button--sm" aria-pressed="false" type="button">Таблицей</button></div>
    <div class="tc-monitor tc-night trend__screen">${trendBars(r)}</div></div>`;
  }
  let body;
  if (r.table) body = trendTable(r);
  else if (r.trendEmpty) body = `<div class="tc-monitor tc-night trend__screen"><p class="trend__empty">За неделю данных о процентах нет</p></div>`;
  else if (r.strip) body = `<div class="tc-monitor tc-night trend__screen">${strip(r)}</div>`;
  else body = `<div class="tc-monitor tc-night trend__screen">${trendLines(r)}</div>`;
  return `<div class="trend"><div class="trend__head"><span class="tc-kicker">7 дней${r.strip ? ' · без процентов' : ''}</span><button class="tc-button tc-button--quiet tc-button--sm" aria-pressed="${r.table ? 'true' : 'false'}" type="button">Таблицей</button></div>${body}</div>`;
}

function runnerCard(r) {
  const presence =
    r.presence === 'online'
      ? chip('На связи', 'success', true)
      : r.presence === 'paused'
        ? chip(`${icon('pause', true)}Приостановлен`, 'warning')
        : chip(`${icon('offline', true)}Не на связи`);
  const signin = r.kind === 'api' ? chip(`${icon('key', true)}Ключ API`) : chip('Подписка');
  const tone = r.cardTone ? ` tc-status-card--${r.cardTone}` : '';
  let middle = '';
  if (r.tooOld) {
    middle = `<p class="runner__callout runner__callout--warning">${icon('alert', true)}<span>Раннер не сообщает лимиты: обновите его до версии ${r.tooOld}.</span></p>`;
  } else if (r.kind === 'api') {
    middle = `<dl class="spend">${r.spend
      .map(([l, v]) => `<div class="spend__tile"><dt class="spend__label">${l}</dt><dd class="spend__value">${usd(v)}</dd></div>`)
      .join('')}</dl>
    <p class="runner__callout">${icon('help', true)}<span>Окон лимитов у ключа API нет: работу ограничивают бюджет проекта и лимиты рабочего пространства Anthropic.</span></p>`;
  } else {
    middle = `<ul class="windows" aria-label="Окна лимитов">${r.windows.map(windowRow).join('')}</ul>`;
  }
  const idle = r.idle
    ? `<p class="runner__callout runner__callout--warning">${icon('clock', true)}<span>Раннер не работал с ${r.idle}. Если вы пользуетесь этой подпиской в другом месте, занято может быть больше.</span></p>`
    : '';
  const grant = r.grant ? `<p class="tc-status-card__note">${icon('lock', true)}<span>${r.grant}</span> <a class="tc-link" href="#">Открыть доступ</a></p>` : '';
  return `<article class="tc-status-card${tone}" aria-labelledby="rc-${r.name}">
  <div class="tc-status-card__row">
    <span class="tc-icon-badge${r.presence === 'online' ? ' tc-icon-badge--accent' : ''}">${icon(r.kind === 'api' ? 'key' : 'gauge', true)}</span>
    <div class="tc-status-card__who">
      <h3 class="tc-status-card__title runner__name" id="rc-${r.name}" tabindex="-1">${r.name}</h3>
      <div class="runner__chips">${presence}${signin}</div>
    </div>
  </div>
  <p class="runner__takes">${r.takes}</p>
  ${middle}
  ${idle}
  ${grant}
  ${r.tooOld ? '' : trend(r)}
  <div class="runner__foot">
    ${r.age ? `<span class="runner__age">${icon('clock', true)}Данные: ${r.age}</span>` : '<span></span>'}
    <a class="tc-link" href="#">Настроить раннер ${icon('chevron-right', true)}</a>
  </div>
</article>`;
}

/* ---------------- data ---------------- */
const TREND_MINI = [
  { five: 54, week: 71 },
  { five: 96, week: 78 },
  { five: 40, week: 84 },
  { five: 35, week: 12 },
  { five: 88, week: 25 },
  { five: null, week: null },
  { five: 62, week: 48 },
];

const R = {
  mini: {
    name: 'mac-mini',
    kind: 'sub',
    presence: 'online',
    takes: 'Сейчас берёт: <strong>до 2</strong> · идёт 2',
    windows: [
      { label: '5 часов', pct: 62, state: 'ok', reset: 'сброс в 19:20' },
      { label: 'Неделя', pct: 48, state: 'ok', reset: 'сброс пн в 09:00' },
    ],
    trend: TREND_MINI,
    trendSr:
      'Неделя по раннеру mac-mini: пик окна «5 часов» — 96 % в субботу; окно «Неделя» — от 12 до 48 % после сброса в понедельник. В среду данных нет.',
    age: '3 мин назад',
  },
  studio: {
    name: 'mac-studio',
    kind: 'sub',
    presence: 'online',
    cardTone: 'danger',
    takes: 'Сейчас берёт: <strong>ждёт сброса в 18:00</strong> · идёт 0',
    windows: [
      { label: '5 часов', state: 'rejected', reset: 'сброс в 18:00', sub: 'процент Claude не сообщает' },
      { label: 'Неделя', state: 'unknown', sub: 'Claude сообщает только о самом занятом окне' },
    ],
    trend: TREND_MINI.map(() => ({ five: null, week: null })),
    strip: ['ok', 'warn', 'ok', 'ok', 'warn', 'none', 'rejected'],
    trendSr: 'Неделя по раннеру mac-studio без процентов: близко к лимиту в субботу и во вторник, лимит исчерпан сегодня, в среду данных нет.',
    age: '1 мин назад',
  },
  ci: {
    name: 'ci-box',
    kind: 'api',
    presence: 'online',
    takes: 'Сейчас берёт: <strong>до 2</strong> · идёт 1 · ограничивает раннер',
    spend: [
      ['Сегодня', 4.1],
      ['7 дней', 38.2],
      ['Этот месяц', 112.6],
    ],
    spendTrend: [6.2, 3.1, 0.8, 7.4, 9.9, 6.7, 4.1],
    trendSr: 'Расходы ci-box за 7 дней: всего 38,20 $, больше всего во вторник — 9,90 $.',
  },
};

const HERO_READY = {
  now: 'до 4',
  nowSub: 'сессий · по правилу лимитов',
  running: '3',
  held: '2',
  heldSub: 'задания',
  reset: 'в 18:00',
  resetSub: '5 часов · mac-studio',
};

/* ---------------- sections ---------------- */
function runnersSection(cards, title = 'Раннеры') {
  return `<section class="section" aria-labelledby="runners-t"><div class="section__head"><h2 class="section__title" id="runners-t">${title}</h2></div><div class="cards">${cards.join('')}</div></section>`;
}

function membersSection() {
  const rows = [
    ['А', 'Анна', 'anna-mbp', 'storify', chip(`${icon('hourglass', true)}Ограничен до 18:00`, 'warning')],
    ['И', 'Илья', 'ilya-linux', 'team-console', chip('Доступен', 'success', true)],
    ['М', 'Марина', 'marina-air', 'storify', chip('На паузе')],
    ['С', 'Сергей', 'sergey-pc', 'team-console, storify', chip(`${icon('offline', true)}Не на связи`)],
  ]
    .map(
      ([a, n, r, p, c]) =>
        `<li class="list__row"><span class="member__avatar" aria-hidden="true">${a}</span><span class="member__who"><span class="member__name">${n}</span><span class="member__meta"><code>${r}</code> · ${p}</span></span>${c}</li>`,
    )
    .join('');
  return `<section class="section" aria-labelledby="members-t"><div class="section__head"><h2 class="section__title" id="members-t">Раннеры участников</h2></div>
  <p class="section__note">Лимиты участников видят только они сами. Здесь — только можно ли сейчас отдать работу.</p>
  <ul class="list">${rows}</ul></section>`;
}

function stepper(n, { invalid = false, label = '' } = {}) {
  const val = n === 0 ? '<span class="stepper__value stepper__value--wait">ждать сброса</span>' : `<span class="stepper__value"><b>${n}</b>&nbsp;${n === 1 ? 'сессия' : n < 5 ? 'сессии' : 'сессий'}</span>`;
  return `<span class="stepper" role="group" aria-label="${label}"${invalid ? ' data-invalid="true"' : ''}><button class="stepper__btn" type="button" aria-label="Меньше сессий">${icon('minus', true)}</button>${val}<button class="stepper__btn" type="button" aria-label="Больше сессий">${icon('plus', true)}</button></span>`;
}

function policy(p = {}) {
  const b = p.bands ?? [50, 75, 90];
  const s = p.sessions ?? [4, 2, 1];
  const err = p.errors ?? {};
  const msg = (k) =>
    err[k] ? `<p class="tc-field__error band__msg" id="err-${k}">${icon('alert', true)}${err[k]}</p>` : '';
  const hint = p.hint ? `<p class="tc-field__hint band__msg">${icon('help', true)}${p.hint}</p>` : '';
  const num = (v, k, aria) =>
    `<input class="tc-input band__num" inputmode="numeric" value="${v}" aria-label="${aria}"${err[k] ? ` aria-invalid="true" aria-describedby="err-${k}"` : ''}/> %`;
  const bandsHtml = `
  <div class="band"><span class="band__label">Занято меньше ${num(b[0], 'b0', 'Граница строки 1, процентов')}</span>${stepper(s[0], { label: `Сессий при занятости меньше ${b[0]} %` })}${hint}${msg('b0')}</div>
  <div class="band"><span class="band__label">От <span class="band__fixed">${b[0]}</span> до ${num(b[1], 'b1', 'Граница строки 2, процентов')}</span>${stepper(s[1], { invalid: !!err.s1, label: `Сессий при занятости от ${b[0]} до ${b[1]} %` })}${msg('b1')}${msg('s1')}</div>
  <div class="band"><span class="band__label">От <span class="band__fixed">${b[1]}</span> до ${num(b[2], 'b2', 'Граница строки 3, процентов')}</span>${stepper(s[2], { label: `Сессий при занятости от ${b[1]} до ${b[2]} %` })}${msg('b2')}</div>
  <div class="band"><span class="band__label">Больше <span class="band__fixed">${b[2]}</span> %</span><span class="band__value-fixed stepper__value--wait">ждать сброса</span></div>`;
  const statusHtml = `
  <div class="band"><span class="band__label">${chip('В норме', 'success')}</span><span class="band__value-fixed">правило не ограничивает</span></div>
  <div class="band"><span class="band__label">${chip('Близко к лимиту', 'warning')}</span>${stepper(1, { label: 'Сессий, когда близко к лимиту' })}</div>
  <div class="band"><span class="band__label">${chip('Лимит исчерпан', 'danger')}</span><span class="band__value-fixed stepper__value--wait">ждать сброса</span></div>
  <div class="band"><span class="band__label">${chip('Нет данных')} или ${chip('Устарело')}</span><span class="band__value-fixed">правило не ограничивает</span></div>`;
  return `<section class="panel" aria-labelledby="policy-t">
  <h2 class="panel__title" id="policy-t" tabindex="-1">Сколько сессий одновременно</h2>
  <p class="panel__lead">Консоль сама решает, сколько сессий Claude запускать сразу, по занятости подписки. Правило действует на каждый раннер с подпиской отдельно, по его самому занятому окну: 5 часов или неделя. Раннеры с ключом API оно не ограничивает.</p>
  <label class="policy__switch"><button class="tc-switch" role="switch" aria-checked="${p.off ? 'false' : 'true'}" type="button"><span class="tc-switch__track"><span class="tc-switch__thumb"></span></span></button>Применять правило</label>
  ${
    p.off
      ? '<p class="policy__off">Правило выключено: работают только лимиты тарифа, команды и раннеров.</p>'
      : `<fieldset class="fieldset"><legend class="tc-kicker">По занятости подписки</legend>${bandsHtml}</fieldset>
  <fieldset class="fieldset"><legend class="tc-kicker">Если процент неизвестен</legend>${statusHtml}</fieldset>
  <p class="policy__preview" aria-live="polite">${icon('gauge', true)}<span>${p.preview ?? 'Сейчас с этими значениями: mac-mini — до 2 (5 часов — 62 %), mac-studio — ждать сброса до 18:00.'}</span></p>`
  }
  <div class="policy__foot"><span>${p.changed ?? 'Изменено: вы, 8 дек в 21:14'}</span><button class="tc-button tc-button--quiet tc-button--sm" type="button">Вернуть по умолчанию</button></div>
</section>`;
}

const TOP = [
  ['#1253', 'Пульт: экраны консоли', 'team-console', 14.2],
  ['#1320', 'Наблюдение за сессиями раннера', 'team-console', 11.85],
  ['#412', 'Импорт задач из CSV', 'storify', 9.8],
  ['#1301', 'Тёмная тема в чате', 'team-console', 6.4],
  ['#398', 'Экспорт отчёта', 'storify', 4.15],
];

function topList(state = 'ready') {
  let body;
  if (state === 'empty') body = `<p class="section__note">За неделю ничего не влито</p>`;
  else if (state === 'error')
    body = `<div class="tc-banner tc-banner--danger">${icon('alert', true)}<span class="tc-banner__text">Не удалось загрузить расходы</span><button class="tc-button tc-button--sm" type="button">Повторить</button></div>`;
  else if (state === 'loading')
    body = `<ol>${TOP.map(() => `<li class="top__row"><span class="tc-skeleton" style="height:var(--space-4)"></span><span class="tc-skeleton" style="width:var(--space-12);height:var(--space-4)"></span></li>`).join('')}</ol>`;
  else
    body = `<ol>${TOP.map(
      ([id, t, p, c]) =>
        `<li class="top__row"><a class="top__title" href="#"><span class="top__id">${id}</span>${t}</a><span class="top__cost">${usd(c)}</span><span class="top__meta">${p}</span><span class="top__label">по ценам API</span></li>`,
    ).join('')}</ol>`;
  return `<section class="panel" aria-labelledby="top-t">
  <div class="section__head"><h2 class="panel__title" id="top-t">Самые дорогие за неделю</h2></div>
  <p class="panel__lead">Влитые за 7 дней, по сумме всех запусков задачи</p>
  ${body}
  ${state === 'ready' ? `<a class="tc-link" href="#">Все расходы в аналитике ${icon('chevron-right', true)}</a>` : ''}
</section>`;
}

function saveBar({ count = 1, error = 0, offline = false } = {}) {
  const reason = error
    ? `<p class="tc-save-bar__reason tc-save-bar__reason--error">Исправьте поля: ${error}</p>`
    : offline
      ? `<p class="tc-save-bar__reason">Нет связи — сохранить не получится</p>`
      : `<p class="tc-save-bar__reason">${count} ${count === 1 ? 'изменение' : 'изменения'}</p>`;
  return `<div class="tc-save-bar" role="region" aria-label="Несохранённые изменения"><div><p class="tc-save-bar__count">Несохранённые изменения</p>${reason}</div><div class="tc-save-bar__actions"><button class="tc-button tc-button--primary" type="button"${offline ? ' disabled' : ''}>Проверить и сохранить</button></div></div>`;
}

/* ---------------- screens ---------------- */
const cap = (title, note = '') => `<p class="frame__cap"><b>${title}</b>${note}</p>`;

const SCREENS = {
  ready: {
    title: 'Готово: известный %, только статус, ключ API, участники, правило',
    render: () =>
      shell(`${pageHead()}
${hero(HERO_READY)}
${runnersSection([runnerCard(R.mini), runnerCard(R.studio), runnerCard(R.ci)])}
${membersSection()}
<div class="lower">${policy()}${topList()}</div>`),
  },
  windows: {
    title: 'Состояния окна и тренда',
    render: () => {
      const warn = {
        ...R.mini,
        name: 'mac-mini',
        cardTone: 'warning',
        takes: 'Сейчас берёт: <strong>до 1</strong> · идёт 1',
        windows: [
          { label: '5 часов', pct: 81, state: 'warn', reset: 'сброс в 19:20' },
          { label: 'Неделя', pct: 64, state: 'ok', reset: 'сброс пн в 09:00' },
        ],
      };
      const over = {
        ...R.mini,
        name: 'mac-pro',
        cardTone: 'danger',
        takes: 'Сейчас берёт: <strong>ждёт сброса в 18:00</strong> · идёт 0',
        windows: [
          { label: '5 часов', pct: 104, state: 'rejected', reset: 'сброс в 18:00' },
          { label: 'Неделя', pct: 71, state: 'ok', reset: 'сброс пн в 09:00' },
          { label: 'Дополнительное использование', state: 'unknown', sub: 'Claude сообщает только о самом занятом окне' },
        ],
        table: true,
      };
      const fresh = {
        name: 'mbp-new',
        kind: 'sub',
        presence: 'online',
        takes: 'Сейчас берёт: <strong>до 4</strong> · идёт 0 · ограничивает раннер',
        windows: [
          { label: '5 часов', state: 'unknown', sub: 'появятся после первого задания на этом раннере' },
          { label: 'Неделя', state: 'unknown', sub: 'появятся после первого задания на этом раннере' },
        ],
        trendEmpty: true,
        age: null,
      };
      const stale = {
        ...R.mini,
        name: 'office-mac',
        takes: 'Сейчас берёт: <strong>до 4</strong> · идёт 0 · ограничивает раннер',
        windows: [
          { label: '5 часов', state: 'stale', sub: 'данные до сброса в 14:00, новых пока нет' },
          { label: 'Неделя', pct: 48, state: 'ok', reset: 'сброс пн в 09:00' },
        ],
        idle: '13:10',
        age: '52 мин назад',
      };
      const old = {
        name: 'old-linux',
        kind: 'sub',
        presence: 'offline',
        takes: 'Сейчас берёт: <strong>ничего</strong> — раннер не на связи',
        tooOld: '0.4.0',
      };
      return shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Известный % · близко к лимиту', ' — warning: тон карточки, слово и цвет полосы; число всегда текстом')}<div class="two">${runnerCard(warn)}${runnerCard(over)}</div></div>
  <p class="frame__cap" style="margin-top:calc(var(--space-6) * -1)">Справа: 104 % — полоса полная, число настоящее; «Таблицей» включено (тренд заменён таблицей с «нет данных» вместо нуля).</p>
  <div class="frame">${cap('Нет данных · Устарело · давно не работал', ' — пунктирная полоса = количество неизвестно, без заливки и без числа')}<div class="two">${runnerCard(fresh)}${runnerCard(stale)}</div></div>
  <div class="frame">${cap('Раннер не сообщает лимиты · не на связи')}<div class="two">${runnerCard(old)}${runnerCard({ ...R.studio, presence: 'paused', cardTone: '', takes: 'Сейчас берёт: <strong>ничего</strong> — раннер приостановлен' })}</div></div>
</div>`);
    },
  },
  'policy-error': {
    title: 'Правило: ошибки проверки и подсказка',
    render: () =>
      shell(`${pageHead()}
<div class="lower">${policy({
        bands: [50, 45, 90],
        sessions: [4, 5, 1],
        hint: 'Больше 3 сразу всё равно не будет: так ограничивает настройка команды.',
        errors: {
          b1: 'Граница должна быть больше, чем в строке выше (50 %).',
          s1: 'При большей занятости сессий не может быть больше, чем выше (4).',
        },
        preview: 'Сейчас с этими значениями: mac-mini — до 4 (5 часов — 62 %), mac-studio — ждать сброса до 18:00.',
      })}${topList()}</div>
${saveBar({ error: 2 })}`),
  },
  confirm: {
    title: 'Подтверждение: было → стало',
    render: (opts) =>
      shell(`${pageHead()}
<div class="lower">${policy({ sessions: [3, 2, 1], preview: 'Сейчас с этими значениями: mac-mini — до 2 (5 часов — 62 %), mac-studio — ждать сброса до 18:00.' })}${topList()}</div>
${saveBar({ count: 1 })}`) +
      `<div class="tc-scrim"></div><section class="tc-dialog" role="dialog" aria-modal="true" aria-labelledby="cf-t">
  <span class="tc-grab" aria-hidden="true"></span>
  <h2 class="tc-dialog__title" id="cf-t" tabindex="-1">Сохранить правило?</h2>
  <ul class="tc-ledger">
    <li class="tc-ledger__row"><span class="tc-ledger__label tc-kicker">Меньше 50 %</span><span class="tc-ledger__value">было <b class="cost">4</b> → стало <b class="cost">3</b> сессии</span></li>
  </ul>
  <p class="page__lead">Применится к следующим заданиям. Идущие задания доработают.</p>
  ${opts.e409 ? `<div class="tc-banner tc-banner--danger" role="alert">${icon('alert', true)}<span class="tc-banner__text">Правило только что изменили в другом окне. Повторите — сохранится поверх новой версии.</span></div>` : ''}
  <div class="tc-dialog__actions"><button class="tc-button" type="button">Отмена</button><button class="tc-button tc-button--primary" type="button">${opts.e409 ? 'Повторить' : 'Сохранить'}</button></div>
</section>`,
  },
  held: {
    title: 'Задание ждёт: строка причины и стоимость',
    render: () => {
      const child = (title, role, state, tone, extra = '', meta = []) =>
        `<li><div class="run-child"><p class="run-child__line">${icon(state === 'Выполняется' ? 'play' : state === 'Готово' ? 'check' : 'clock', true)}<span class="run-child__title">${title}</span><span class="run-child__role">${role}</span>${chip(state, tone)}${meta.map((m) => `<span class="run-child__meta">${m}</span>`).join('')}</p>${extra}</div></li>`;
      const hold = (text, link = true) =>
        `<p class="hold run-child__note">${icon('hourglass', true)}<span>${text}</span>${link ? '<a class="tc-link" href="#">Подробнее</a>' : ''}</p>`;
      const watch = `<p class="run-child__watch"><span class="tc-meter"><span class="tc-meter__fill" style="width:42%"></span></span>Контекст 84k из 200k · сессия 1 <span class="s3-tag">#1320 S3</span></p>`;
      const runOwner = `<article class="tc-status-card"><div class="run">
  <h3 class="run__title">Прогон спринта · шаг 3 из 20</h3>
  <p class="run__note">Стоимость прогона: <b class="cost">${usd(31.2)}</b> <span class="cost-label">· по ценам API</span></p>
  <p class="run__note hold">${icon('hourglass', true)}<span>2 ждут сброса лимита в 18:00 ·</span><a class="tc-link" href="#">Лимиты</a></p>
  <ol class="run__list">
    ${child('Задача #1290', 'Разработчик', 'Готово', 'success', '', ['идёт 18 мин', 'PR #1301', `<b class="cost">${usd(2.1)}</b>`])}
    ${child('Задача #1291', 'Разработчик', 'Выполняется', 'warning', watch, ['идёт 6 мин'])}
    ${child('Задача #412', 'Разработчик', 'В очереди', '', hold('Ждёт сброса лимита в 18:00'))}
    ${child('Ревью · QA', 'QA', 'В очереди', '', hold('Ждёт места: по правилу лимитов сейчас до 2 сессий сразу, все заняты'))}
  </ol></div></article>`;
      const runMember = `<article class="tc-status-card"><div class="run">
  <h3 class="run__title">Прогон спринта · шаг 3 из 20</h3>
  <ol class="run__list">
    ${child('Задача #412', 'Разработчик', 'В очереди', '', hold('Ждёт сброса лимита в 18:00', false))}
    ${child('Ревью · QA', 'QA', 'В очереди', '', hold('Ждёт свободного места', false))}
    ${child('Задача #418', 'Разработчик', 'В очереди', '', hold('Ждёт места: в команде до 2 задач сразу', false))}
  </ol></div></article>`;
      const jobCard = (rows, title) => `<article class="tc-status-card"><div class="tc-status-card__row"><div class="tc-status-card__who"><h3 class="tc-status-card__title">${title}</h3></div></div><dl class="tc-ledger">${rows
        .map(([l, v]) => `<div class="tc-ledger__row"><dt class="tc-ledger__label tc-kicker">${l}</dt><dd class="tc-ledger__value">${v}</dd></div>`)
        .join('')}</dl></article>`;
      const board = jobCard(
        [
          ['Раннер', `<span class="hold">${icon('hourglass', true)}<span>Ждёт сброса лимита в 18:00</span><a class="tc-link" href="#">Подробнее</a></span>`],
          ['В очереди с', '13:42'],
        ],
        'Задача #412 · В очереди',
      );
      const boardDone = jobCard(
        [
          ['Раннер', '<code class="runner__name">mac-mini</code>'],
          ['Завершено', '14:01'],
          ['Стоимость', `<b class="cost">${usd(2.1)}</b>`],
        ],
        'Задача #1290 · Готово',
      );
      const task = jobCard(
        [
          ['Исполнитель', `Разработчик<span class="hold" style="flex-basis:100%">${icon('hourglass', true)}<span>Ждёт места на раннере mac-mini: до 2 сразу</span><a class="tc-link" href="#">Подробнее</a></span>`],
          ['Стоимость', `<span><b class="cost">${usd(12.4)}</b> <span class="cost-label">· по ценам API</span></span><span class="top__meta" style="flex-basis:100%">7 запусков: разработка ${usd(9.1)}, проверки ${usd(3.3)}</span>`],
        ],
        'Задача #412 · экран задачи',
      );
      const costVariants = jobCard(
        [
          ['Идёт', `<span><b class="cost">${usd(8.2)}</b> пока · работа идёт</span>`],
          ['Неполно', `<span>не меньше <b class="cost">${usd(5.1)}</b> — у 2 запусков нет данных о стоимости</span>`],
          ['Смешано', `<span><b class="cost">${usd(17.9)}</b> <span class="cost-label">· включая эквивалент подписки</span></span>`],
          ['Нет запусков', '—'],
        ],
        'Стоимость · варианты строки',
      );
      return shell(`<header class="page__head"><div class="page__titles"><h1 class="page__title">Где видно ожидание и стоимость</h1><p class="page__lead">Строки существующих экранов; добавлены только строка причины (песочные часы) и сумма. Ряды прогона не перестраиваются: строка идёт в слот заметки, как «run.leaseLapsed».</p></div></header>
<div class="gallery">
  <div class="frame">${cap('Прогон · владелец', ' — сводка: стоимость + «2 ждут сброса… · Лимиты»; ряд: стоимость в meta, причина в слоте заметки')}${runOwner}</div>
  <div class="frame">${cap('Прогон · участник', ' — без имени раннера, без числа правила, без ссылки и без стоимости')}${runMember}</div>
  <div class="frame">${cap('Шесть строк причины', ' — сервер выводит причину при чтении (JobDto.held); под строкой — что видит участник')}<article class="tc-status-card"><ul class="windows" style="grid-template-columns:minmax(0,1fr)">
    ${[
      ['limit-reset', 'Ждёт сброса лимита в 18:00', 'то же, без ссылки'],
      ['limit-reset · время неизвестно', 'Ждёт, пока освободится лимит Claude', 'то же'],
      ['policy-cap', 'Ждёт места: по правилу лимитов сейчас до 2 сессий сразу, все заняты', 'Ждёт свободного места'],
      ['runner-cap', 'Ждёт места на раннере mac-mini: до 2 сразу', 'Ждёт свободного места'],
      ['team-cap', 'Ждёт места: в команде до 2 задач сразу', 'то же'],
      ['plan-cap', 'Ждёт места: тариф аккаунта — до 4 заданий сразу', 'то же'],
    ].map(([k, t, m]) => `<li style="display:grid;gap:var(--space-1)"><span class="tc-kicker">${k}</span>${hold(t, true)}<span class="top__meta">участник: ${m}</span></li>`).join('')}
  </ul></article></div>
  <div class="frame">${cap('Остановка по бюджету (#684)', ' — кнопка переименована: «Лимиты» теперь значит одну страницу')}<div class="tc-banner tc-banner--warning">${icon('pause', true)}<span class="tc-banner__text">Проект team-console остановлен: потрачен месячный бюджет 200,00 $.</span><button class="tc-button tc-button--sm" type="button">Открыть бюджет</button></div></div>
  <div class="frame">${cap('Карточка задания на доске')}<div class="two">${board}${boardDone}</div></div>
  <div class="frame">${cap('Экран задачи · владелец')}<div class="two">${task}${costVariants}</div></div>
</div>`);
    },
  },
  member: {
    title: 'Участник: свой раннер в своём аккаунте',
    render: () =>
      shell(
        `${pageHead()}
${hero({ now: 'до 2', nowSub: 'сессий · по правилу лимитов', running: '1', held: 'нет', reset: 'в 20:40', resetSub: '5 часов · ilya-linux' })}
${runnersSection([
  runnerCard({
    ...R.mini,
    name: 'ilya-linux',
    takes: 'Сейчас берёт: <strong>до 2</strong> · идёт 1',
    windows: [
      { label: '5 часов', pct: 57, state: 'ok', reset: 'сброс в 20:40' },
      { label: 'Неделя', pct: 33, state: 'ok', reset: 'сброс вт в 11:00' },
    ],
    grant: 'В проекте team-console: до 2 сразу (настройка доступа)',
    age: '6 мин назад',
  }),
])}
<div class="lower">${policy({ changed: 'Правило по умолчанию', preview: 'Сейчас с этими значениями: ilya-linux — до 2 (5 часов — 57 %).' })}${topList('empty')}</div>`,
        { account: 'member' },
      ),
  },
  empty: {
    title: 'Пусто: раннеров нет',
    render: () =>
      shell(`${pageHead()}
${hero({ now: 'до 4', nowSub: 'сессий · тариф аккаунта', running: '0', held: 'нет', reset: 'неизвестно' })}
<section class="section"><h2 class="section__title">Раннеры</h2>
<div class="tc-status-card"><div class="tc-state-block">${icon('gauge')}<h3 class="tc-state-block__title">Раннеров пока нет</h3><p class="tc-state-block__body">Лимиты появятся, когда подключите раннер и он выполнит первое задание.</p><a class="tc-button tc-button--primary" href="#">${icon('plus', true)}Подключить раннер</a></div></div></section>
<div class="lower">${policy({ changed: 'Правило по умолчанию', preview: 'Сейчас с этими значениями: раннеров с подпиской нет.' })}${topList('empty')}</div>`),
  },
  loading: {
    title: 'Загрузка: скелеты в итоговом размере',
    render: () => {
      const sk = (w, h = 'var(--space-4)') => `<span class="tc-skeleton" style="width:${w};height:${h}"></span>`;
      const card = `<div class="tc-status-card">${sk('40%', 'var(--space-6)')}${sk('60%')}<div class="windows"><div class="win">${sk('80%')}${sk('100%', 'var(--space-1)')}${sk('var(--space-10)')}${sk('var(--space-16)')}</div><div class="win">${sk('80%')}${sk('100%', 'var(--space-1)')}${sk('var(--space-10)')}${sk('var(--space-16)')}</div></div>${sk('100%', 'calc(var(--space-16) + var(--space-8))')}</div>`;
      const tile = `<div class="hero__tile hero__tile--now" style="--tile-hue:var(--night-border-strong)">${sk('70%', 'var(--space-8)')}${sk('50%', 'var(--space-3)')}</div>`;
      return shell(
        `${pageHead({ busy: true })}<p class="tc-sr-only" role="status">Загружаем лимиты…</p>
<section class="tc-monitor tc-night" aria-hidden="true"><div class="hero__top">${sk('var(--stat-min-w)', 'var(--space-5)')}</div><div class="hero__tiles">${tile}${tile}${tile}${tile}</div></section>
<section class="section"><h2 class="section__title">Раннеры</h2><div class="cards">${card}${card}</div></section>
<div class="lower"><div class="panel">${sk('60%', 'var(--space-6)')}${sk('100%', 'var(--space-12)')}${[1, 2, 3, 4].map(() => sk('100%', 'var(--control-h)')).join('')}</div>${topList('loading')}</div>`,
      ).replace('<main class="page', '<main aria-busy="true" class="page');
    },
  },
  errors: {
    title: 'Ошибки: устарело, нет сети, 429, блок, вся страница, не владелец',
    render: () => {
      const banner = (tone, ic, text, btn) =>
        `<div class="tc-banner tc-banner--${tone}" role="status">${icon(ic, true)}<span class="tc-banner__text">${text}</span>${btn ? `<button class="tc-button tc-button--sm" type="button">${btn}</button>` : ''}</div>`;
      return shell(`${pageHead()}
<div class="gallery">
  <div class="frame">${cap('Не удалось обновить', ' — данные остаются, баннер над пультом')}${banner('warning', 'alert', 'Не удалось обновить — показаны данные на 14:05.', 'Повторить')}</div>
  <div class="frame">${cap('Нет сети', ' — сохранение правила выключено')}${banner('warning', 'offline', 'Нет сети. Показаны данные на 14:05; обновим, когда связь вернётся.')}${saveBar({ offline: true })}</div>
  <div class="frame">${cap('429')}<p class="page__updated">${icon('clock', true)}Консоль просит подождать — обновим в 14:07</p></div>
  <div class="frame">${cap('Блок не загрузился', ' — остальное на месте')}<div class="lower"><section class="panel"><h2 class="panel__title">Сколько сессий одновременно</h2>${banner('danger', 'alert', 'Не удалось загрузить', 'Повторить')}</section>${topList('error')}</div></div>
  <div class="frame">${cap('Ничего не загрузилось')}<div class="tc-status-card"><div class="tc-state-block">${icon('offline')}<h3 class="tc-state-block__title">Не удалось загрузить лимиты</h3><p class="tc-state-block__body">Проверьте связь и попробуйте ещё раз.</p><button class="tc-button" type="button">${icon('refresh', true)}Повторить</button></div></div></div>
  <div class="frame">${cap('Участник открыл /limits в аккаунте владельца')}<div class="tc-status-card"><div class="tc-state-block">${icon('lock')}<h3 class="tc-state-block__title">Лимиты видит владелец аккаунта</h3><p class="tc-state-block__body">Вы участник этого аккаунта. Лимиты своих раннеров вы видите в своём аккаунте.</p></div></div></div>
</div>`);
    },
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
  root.innerHTML = SCREENS[s].render({ e409: q.get('e') === '409' });
  document.title = `#1326 · ${SCREENS[s].title}`;
} else {
  root.innerHTML = `<main class="page"><h1 class="page__title">#1326 «Лимиты» — макет</h1>
  <p class="page__lead">Статичный макет для одобрения. Тема и экран — в панели справа сверху. Ширина: Mac — окно ≥ 1024 px, телефон — 390 px.</p>
  <ul class="index">${Object.entries(SCREENS)
    .map(([k, v]) => `<li><a class="tc-link" href="?s=${k}&t=light">${v.title}</a> · <a class="tc-link" href="?s=${k}&t=dark">ночь</a></li>`)
    .join('')}<li><a class="tc-link" href="?s=confirm&e=409&t=light">Подтверждение: 409 «правило только что изменили»</a></li></ul></main>`;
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

// The rule switch flips in the mock, so its off state can be seen.
document.querySelectorAll('.tc-switch').forEach((sw) =>
  sw.addEventListener('click', () => sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true'))),
);
