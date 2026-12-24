// #1556 PR page, static mock: ?state=<id>&theme=light|dark&device=mac|phone (&shot=1 hides the mock toolbar).
// Copy is the UX spec's (docs/design/ux/1556-pr-page.md), ru, formal «вы». The PR, sha and file are invented.
'use strict';

const GLYPHS = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  'chevron-left': 'M15 6l-6 6 6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9L2.7 17.2A2 2 0 004.4 20h15.2a2 2 0 001.7-2.8L13.7 3.9a2 2 0 00-3.4 0z',
  inbox: 'M3 13l2.5-8h13L21 13M3 13v6h18v-6M3 13h5l1.5 3h5L16 13h5',
  plus: 'M12 5v14M5 12h14',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chat: 'M4 5h16v11H9l-5 4z',
  board: 'M4 4h16v16H4zM9 4v16M15 4v16',
  chart: 'M3 20h18M6 20v-7M12 20V5M18 20v-10',
  decisions: 'M6 3.5h8.5L18 7v13.5H6zM14.5 3.5V7H18M9 13.5l2 2 4-4.5',
  stack: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  play: 'M7 4l12 8-12 8z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17v.5',
  offline: 'M2 8.5a15 15 0 0120 0M5.5 12a10 10 0 0113 0M9 15.5a5 5 0 016 0M12 19v.5M3 3l18 18',
  pause: 'M9 6v12M15 6v12',
  refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5V9H15',
  lock: 'M7 10.5h10a2 2 0 012 2V18a2 2 0 01-2 2H7a2 2 0 01-2-2v-5.5a2 2 0 012-2zM8.5 10.5V8a3.5 3.5 0 017 0v2.5',
  bell: 'M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 20.5a2 2 0 004 0',
  more: 'M6.5 11.2a.8.8 0 110 1.6.8.8 0 010-1.6zM12 11.2a.8.8 0 110 1.6.8.8 0 010-1.6zM17.5 11.2a.8.8 0 110 1.6.8.8 0 010-1.6z',
  file: 'M6 3.5h8.5L18 7v13.5H6zM14.5 3.5V7H18',
  download: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14',
  settings:
    'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
};

const icon = (name, sm = false) =>
  `<span class="tc-icon${sm ? ' tc-icon--sm' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="${GLYPHS[name]}"/></svg></span>`;
const chip = (text, tone = '') => `<span class="tc-chip${tone ? ' tc-chip--' + tone : ''}">${text}</span>`;
const mono = (text) => `<span class="mono">${text}</span>`;

const PR = { n: 1612, title: 'Доска открывается без двойной загрузки', sha: 'a1b2c3d', at: '14:05' };
const SUMMARY =
  'Доска открывается быстрее: раньше она загружала задачи дважды, и список на секунду мигал. Теперь мигания нет. Других видимых изменений нет.';

/* ---------------- actions ---------------- */
const OFF_HINT = 'Станет доступно, когда всё будет готово.';
const mergeOn = `<button class="tc-button tc-button--primary tc-button--block" type="button" aria-label="Слить PR #${PR.n} в dev" data-head="${PR.sha}" data-go="confirm">Слить в dev</button>`;
const mergeOff = (hint = OFF_HINT) =>
  `<button class="tc-button tc-button--off tc-button--block" type="button" aria-disabled="true" aria-describedby="why why-hint" aria-label="Слить PR #${PR.n} в dev">Слить в dev</button><p class="ready__hint" id="why-hint">${hint}</p>`;
const merging = `<button class="tc-button tc-button--primary tc-button--block tc-button--loading" type="button" aria-busy="true"><span class="tc-spinner" aria-hidden="true"></span>Сливаем…</button>`;
const plain = (label, go = 'ready', ic = '') =>
  `<button class="tc-button tc-button--block" type="button" data-go="${go}">${ic ? icon(ic, true) : ''}${label}</button>`;
const ext = (label) => `<a class="tc-button tc-button--block" href="#" data-noop>${label}${icon('external', true)}</a>`;
const seen = `<p class="ready__seen">Изменились экраны: 3. <a class="tc-link" href="#shots-h" data-shots>Посмотреть</a></p>`;
const only = `<p class="ready__only">${icon('lock', true)}Слить PR может только владелец аккаунта.</p>`;
const reasons = (list) => `<ul class="ready__reasons" id="why">${list.map((r) => `<li>${r}</li>`).join('')}</ul>`;
const p = (text, id = '') => `<p${id ? ` id="${id}"` : ''}>${text}</p>`;

const READY = { tone: 'success', chip: ['Готов', 'success'], title: 'Можно слить.', body: p('Проверки прошли, ревью одобрило последнюю версию.') };

/*
 * Each state: tone (Callout and chip), edge (the card's border, only for go and failed), title, body, action;
 * optional banner (sits on top of the pinned card), shots/rec/files/summary sub-states, sheet.
 * Tone rule: success = can go in or went in; warning = waits on someone (the team, the owner's stop, a refresh);
 * danger = something broke on its own; neutral = facts with no judgement (forks, checking, closed).
 */
const S = {
  loading: { label: 'Загрузка', loading: true },
  ready: { label: 'Можно слить', ...READY, edge: 'success', action: seen + mergeOn },
  'not-ready': {
    label: 'Пока нельзя слить',
    tone: 'warning',
    chip: ['Не готов', 'warning'],
    title: 'Пока нельзя слить.',
    body:
      p('Чего не хватает:') +
      reasons([
        'Ревью кода ещё не сделано. Команда запустит его сама.',
        'Автоматические проверки не прошли. Разработчик исправит; подробности в GitHub.',
        'Нужна проверка безопасности: PR меняет доступы или зависимости. Команда запустит её сама.',
      ]),
    action: mergeOff(),
  },
  'ci-running': {
    label: 'Идут проверки',
    tone: 'neutral',
    chip: ['Проверки'],
    live: true,
    title: 'Идут автоматические проверки.',
    body: p('Обычно 5–10 минут. Обновим сами.', 'why'),
    action: mergeOff(),
  },
  'could-not-check': {
    label: 'Не удалось проверить',
    tone: 'danger',
    chip: ['Неизвестно', 'danger'],
    title: 'Не удалось проверить готовность.',
    body: p('GitHub не ответил или настройки проекта не прочитались. Пока проверка не пройдёт, слить нельзя.'),
    action: plain('Повторить', 'ready', 'refresh'),
  },
  stale: {
    label: 'В PR новые изменения',
    banner: { tone: 'warning', ic: 'alert', text: '<b>В PR появились новые изменения.</b> Обновите страницу, чтобы проверить их перед слиянием.' },
    tone: 'warning',
    chip: ['Устарело', 'warning'],
    title: 'Состояние на 14:05 устарело.',
    body: p('Кнопки слияния нет, пока страница не обновлена.'),
    action: plain('Обновить', 'ready', 'refresh'),
    shots: 'outdated',
  },
  'stale-base': {
    label: 'Целевая ветка изменилась',
    tone: 'warning',
    chip: ['Устарело', 'warning'],
    title: 'Целевая ветка PR изменилась.',
    body: p('Обновите страницу, чтобы проверить заново.'),
    action: plain('Обновить', 'ready', 'refresh'),
  },
  conflict: {
    label: 'Конфликт',
    tone: 'warning',
    chip: ['Не готов', 'warning'],
    title: 'PR конфликтует с dev.',
    body: p('Разработчик должен обновить ветку; из консоли это не исправить.', 'why'),
    action: mergeOff(),
  },
  draft: {
    label: 'Черновик',
    tone: 'neutral',
    chip: ['Черновик'],
    title: 'Это черновик.',
    body: p('Слить можно, когда автор отметит PR готовым.', 'why'),
    action: mergeOff(),
  },
  fork: {
    label: 'Из форка',
    tone: 'neutral',
    chip: ['Форк'],
    title: 'PR из чужой копии репозитория.',
    body: p('Такие PR сливаются только в GitHub.'),
    action: ext('Открыть в GitHub'),
    rec: 'fork',
  },
  'wrong-base': {
    label: 'Не в dev',
    base: 'main',
    tone: 'neutral',
    chip: ['Не в dev'],
    title: 'PR направлен в main, а не в dev.',
    body: p('Из консоли сливаются только PR в dev.'),
    action: ext('Открыть в GitHub'),
  },
  hold: {
    label: 'Остановлено владельцем',
    tone: 'warning',
    chip: ['Остановлен', 'warning'],
    title: 'Вы остановили слияние.',
    body: p('Причина: «Сначала посмотрю на телефоне в тёмной теме»'),
    action: plain('Снять остановку'),
  },
  'merge-off': {
    label: 'Слияние выключено',
    ...READY,
    body: READY.body + p('Слияние из консоли выключено. Слить можно в GitHub.'),
    action: ext('Открыть в GitHub'),
  },
  'no-permission': {
    label: 'Нет права у приложения',
    ...READY,
    body: READY.body + p('У приложения консоли нет права сливать PR в этом репозитории. Владелец выдаёт его в GitHub один раз.'),
    action: `<a class="tc-button tc-button--block" href="#" data-noop>${icon('help', true)}Как выдать доступ</a>`,
  },
  'in-flight': {
    label: 'Слияние уже идёт',
    tone: 'neutral',
    chip: ['Идёт'],
    live: true,
    title: 'Слияние уже идёт',
    body: p('из другой вкладки или устройства. Результат появится здесь.'),
    action: '',
  },
  confirm: { label: 'Подтверждение', ...READY, edge: 'success', action: seen + mergeOn, sheet: 'confirm' },
  merging: { label: 'Сливаем…', ...READY, edge: 'success', action: merging, sheet: 'merging' },
  'sheet-stale': {
    label: 'Подтверждение: PR изменился',
    tone: 'warning',
    chip: ['Устарело', 'warning'],
    title: 'Состояние на 14:05 устарело.',
    body: p('Кнопки слияния нет, пока страница не обновлена.'),
    action: plain('Обновить', 'ready', 'refresh'),
    sheet: 'stale',
  },
  unknown: {
    label: 'Проверяем, прошло ли слияние',
    tone: 'neutral',
    chip: ['Проверяем'],
    live: true,
    title: 'Проверяем, прошло ли слияние.',
    body: p('GitHub не ответил вовремя. Повторно не сливаем; ответ будет в течение 2 минут.'),
    action: '',
  },
  merged: {
    label: 'Слито',
    head: 'Слит',
    tone: 'success',
    seal: 'Слито',
    edge: 'success',
    title: 'Слито в dev.',
    body: p(`Коммит ${mono('9f8e7d6')} · 14:07.`) + p('Dev-консоль обновится примерно через 4 минуты.'),
    action: ext('Коммит в GitHub'),
  },
  failed: {
    label: 'Не удалось слить',
    tone: 'danger',
    chip: ['Ошибка', 'danger'],
    edge: 'danger',
    title: 'Не удалось слить.',
    alert: true,
    body: p('GitHub не разрешил слияние: ветка dev требует условий, которые ещё не выполнены.'),
    action: plain('Обновить', 'ready', 'refresh'),
  },
  'already-merged': {
    label: 'Уже слит',
    head: 'Слит',
    tone: 'neutral',
    chip: ['Слит'],
    title: 'PR уже слит 24.12 в 18:40.',
    body: '',
    action: ext('Открыть в GitHub'),
  },
  closed: {
    label: 'Закрыт',
    head: 'Закрыт',
    tone: 'neutral',
    chip: ['Закрыт'],
    title: 'PR закрыт без слияния.',
    body: '',
    action: ext('Открыть в GitHub'),
    shots: 'expired',
  },
  offline: {
    label: 'Нет сети',
    banner: { tone: 'warning', ic: 'offline', text: '<b>Нет сети.</b> Показано состояние на 14:05. Слить можно, когда связь вернётся.' },
    ...READY,
    action: mergeOff('Нет сети.'),
  },
  member: { label: 'Участник', ...READY, action: only },
  'shots-building': { label: 'До/после: готовятся', ...READY, edge: 'success', action: mergeOn, shots: 'building' },
  'shots-none': { label: 'До/после: снимков нет', ...READY, edge: 'success', action: mergeOn, shots: 'none' },
  'shots-same': { label: 'До/после: без изменений', ...READY, edge: 'success', action: mergeOn, shots: 'same' },
  'shots-failed': { label: 'До/после: ошибка', ...READY, edge: 'success', action: mergeOn, shots: 'failed' },
  'no-summary': { label: 'Нет текста для вас', ...READY, edge: 'success', action: seen + mergeOn, summary: false },
  'files-off': { label: 'Файлы выключены', ...READY, edge: 'success', action: seen + mergeOn, files: 'off' },
};

/* ---------------- drawn placeholders (pictures, not UI: a light and a dark console screen in their own tokens) ---------------- */
function phoneShot(after) {
  // The light board on a phone, 180 x 390; the frame shows its top (--thumb-ratio), the viewer the whole screen.
  const c = { bg: 'var(--pult-day-bg)', sf: 'var(--pult-day-surface)', ln: 'var(--pult-day-border)', tx: 'var(--pult-day-text)', t3: 'var(--pult-day-border-strong)', ac: 'var(--pult-day-accent)', so: 'var(--pult-day-accent-soft)', sk: 'var(--pult-day-bg-sunken)' };
  const card = (y, w, mark) =>
    `<rect x="10" y="${y}" width="160" height="34" rx="4" fill="${c.sf}" stroke="${c.ln}"/><rect x="18" y="${y + 8}" width="${w}" height="5" rx="2" fill="${c.tx}"/><rect x="18" y="${y + 20}" width="60" height="4" rx="2" fill="${c.t3}"/>${mark ? `<rect x="134" y="${y + 18}" width="28" height="9" rx="4.5" fill="${c.so}"/>` : ''}`;
  const top = `<rect width="180" height="390" fill="${c.bg}"/><rect width="180" height="26" fill="${c.sf}"/><rect y="26" width="180" height="1" fill="${c.ln}"/><rect x="12" y="9" width="46" height="8" rx="2" fill="${c.tx}"/><circle cx="164" cy="13" r="5" fill="${c.t3}"/>
    <rect x="10" y="34" width="34" height="10" rx="5" fill="${c.so}"/><rect x="48" y="34" width="34" height="10" rx="5" fill="${c.sk}"/><rect x="86" y="34" width="34" height="10" rx="5" fill="${c.sk}"/>`;
  const body = after
    ? card(52, 96, true) + card(92, 120) + card(132, 80, true) + card(172, 108) + card(212, 90) + card(252, 116)
    : // before: the list drawn twice — a skeleton under a second copy that flickers in
      `<rect x="10" y="52" width="160" height="34" rx="4" fill="${c.sk}"/><rect x="10" y="92" width="160" height="34" rx="4" fill="${c.sk}"/>` +
      `<g opacity="0.55">${card(64, 96, true)}${card(104, 120)}</g>` +
      card(144, 96, true) + card(184, 120) + card(224, 80, true) + card(264, 108) +
      `<rect x="0" y="27" width="70" height="2" fill="${c.ac}"/>`;
  return `<svg viewBox="0 0 180 390" role="presentation" focusable="false">${top}${body}</svg>`;
}

function macShot(after) {
  // The dark board on a Mac, 320 x 200, whole.
  const c = { bg: 'var(--night-bg)', sf: 'var(--night-surface)', ln: 'var(--night-border)', st: 'var(--night-border-strong)', tx: 'var(--night-text)', t2: 'var(--night-text-2)', bu: 'var(--night-build)' };
  const col = (x, n, offset = 0) => {
    let out = `<rect x="${x}" y="34" width="78" height="158" rx="4" fill="${c.bg}" stroke="${c.ln}"/><rect x="${x + 8}" y="41" width="30" height="4" rx="2" fill="${c.t2}"/>`;
    for (let i = 0; i < n; i += 1) {
      const y = 52 + i * 30 + offset;
      out += `<rect x="${x + 6}" y="${y}" width="66" height="24" rx="3" fill="${c.sf}" stroke="${c.st}"/><rect x="${x + 11}" y="${y + 6}" width="${38 + ((i * 13 + x) % 18)}" height="3.5" rx="1.5" fill="${c.tx}"/><rect x="${x + 11}" y="${y + 14}" width="26" height="3" rx="1.5" fill="${c.t2}"/>`;
    }
    return out;
  };
  const chrome = `<rect width="320" height="200" fill="${c.bg}"/><rect width="54" height="200" fill="${c.sf}"/><rect x="54" width="1" height="200" fill="${c.ln}"/>
    <rect x="8" y="10" width="34" height="5" rx="2" fill="${c.tx}"/>${[24, 36, 48, 60].map((y) => `<rect x="8" y="${y}" width="${y === 24 ? 38 : 30}" height="4" rx="2" fill="${c.t2}"/>`).join('')}
    <rect x="64" y="12" width="70" height="7" rx="2" fill="${c.tx}"/>`;
  const body = after
    ? col(64, 4) + col(148, 3) + col(232, 2) + `<rect x="238" y="112" width="66" height="24" rx="3" fill="none" stroke="${c.bu}"/>`
    : // before: the second load shifts every column down and leaves a loading strip across the board
      `<rect x="64" y="26" width="248" height="3" rx="1.5" fill="${c.bu}" opacity="0.7"/>` + col(64, 3, 26) + col(148, 3, 26) + col(232, 2, 26) +
      `<rect x="70" y="52" width="66" height="20" rx="3" fill="${c.ln}"/><rect x="154" y="52" width="66" height="20" rx="3" fill="${c.ln}"/><rect x="238" y="52" width="66" height="20" rx="3" fill="${c.ln}"/>`;
  return `<svg viewBox="0 0 320 200" role="presentation" focusable="false">${chrome}${body}</svg>`;
}

/* ---------------- blocks ---------------- */
function card(st) {
  if (st.loading) {
    return `<section class="panel ready" aria-busy="true" aria-labelledby="card-h">
      <div class="ready__head"><h2 class="tc-kicker" id="card-h">Готовность к слиянию</h2></div>
      <span class="tc-sr-only">Проверяем готовность</span>
      <div class="ready__skel"><span class="tc-skeleton" style="height: var(--fs-xl); width: 60%"></span><span class="tc-skeleton" style="height: var(--fs-sm)"></span><span class="tc-skeleton" style="height: var(--fs-sm); width: 80%"></span><span class="tc-skeleton" style="height: var(--control-h); border-radius: var(--r-md)"></span></div>
    </section>`;
  }
  const mark = st.seal
    ? `<span class="tc-seal tc-seal--ink" data-ink="success">${st.seal}</span>`
    : chip(st.chip[0], st.chip[1]);
  const tone = st.tone && st.tone !== 'neutral' ? ` tc-callout--${st.tone}` : '';
  const live = st.live ? '<span class="tc-live-dot" aria-hidden="true"></span>' : '';
  return `<section class="panel ready${st.edge ? ' ready--' + st.edge : ''}" aria-labelledby="card-h">
    <div class="ready__head"><h2 class="tc-kicker" id="card-h">Готовность к слиянию</h2>${mark}</div>
    <div class="tc-callout${tone}">
      <p tc-callout-title class="ready__status" id="card-status" tabindex="-1">${live}<span>${st.title}</span></p>
      ${st.body ? `<div class="ready__body" ${st.alert ? 'role="alert"' : 'role="status" aria-live="polite"'}>${st.body}</div>` : ''}
    </div>
    ${st.action ? `<div class="ready__action">${st.action}</div>` : ''}
  </section>`;
}

function banner(b) {
  if (!b) return '';
  const act = b.act ? `<div tc-banner-actions><button class="tc-button tc-button--sm" type="button" data-go="ready">${icon('refresh', true)}${b.act}</button></div>` : '';
  return `<div class="tc-banner tc-banner--${b.tone}" role="status">${icon(b.ic).replace('class="tc-icon"', 'class="tc-icon" tc-banner-icon')}<p tc-banner-text>${b.text}</p>${act}</div>`;
}

function summary(st) {
  if (st.loading) return `<section class="panel"><span class="tc-skeleton" style="height: var(--fs-lg); width: 40%"></span><span class="tc-skeleton" style="height: var(--fs-sm)"></span><span class="tc-skeleton" style="height: var(--fs-sm); width: 70%"></span></section>`;
  const body =
    st.summary === false
      ? `<p class="panel__note">Автор не описал изменения для вас.</p>`
      : `<p class="tc-kicker">Со слов автора PR</p><div class="tc-callout"><p class="quote" dir="auto">${SUMMARY}</p></div>`;
  return `<section class="panel" aria-labelledby="sum-h"><h2 class="panel__title" id="sum-h">Что изменится для вас</h2>${body}</section>`;
}

function pair(name, draw, phone, old) {
  const shot = (when, after) =>
    `<figure class="shot"><button class="shot__frame" type="button" aria-label="${name} — ${when}">${draw(after)}</button><figcaption class="shot__cap">${when === 'до' ? 'До' : 'После'}</figcaption></figure>`;
  if (!phone) {
    return `<div class="pair${old ? ' pair--old' : ''}"><h3 class="panel__sub">${name}</h3><div class="pair__two">${shot('до', false)}${shot('после', true)}</div></div>`;
  }
  const id = name.replace(/[^a-zа-яё]/gi, '').slice(0, 12);
  return `<div class="pair${old ? ' pair--old' : ''}" data-pair><h3 class="panel__sub">${name}</h3>
    <fieldset class="tc-segmented pair__seg"><legend class="tc-sr-only">Какую версию показать</legend>
      <div class="tc-segmented__options tc-track">
        <label class="tc-segment tc-track__cell"><input type="radio" name="v-${id}" value="before"><span class="tc-segment__text">До</span></label>
        <label class="tc-segment tc-track__cell"><input type="radio" name="v-${id}" value="after" checked><span class="tc-segment__text">После</span></label>
      </div></fieldset>
    <div data-when="after">${shot('после', true)}</div><div data-when="before" hidden>${shot('до', false)}</div></div>`;
}

function shots(st, phone) {
  if (st.loading) return '';
  const kind = st.shots || 'ready';
  const recording =
    st.rec === 'fork'
      ? `<p class="panel__note">Запись недоступна для PR из форка.</p>`
      : `<div class="rec"><button class="rec__poster" type="button" aria-label="Открыть доску: до и после — запись, 0:12">${icon('play')}${chip('0:12')}</button><p class="rec__text">Открыть доску: до и после<span>Запись · не запускается сама</span></p></div>`;
  let body;
  switch (kind) {
    case 'building':
      body = `<p class="panel__note">Готовим снимки экранов, обычно до 10 минут.</p><div class="pair__two"><span class="tc-skeleton pair__skel"></span><span class="tc-skeleton pair__skel"></span></div>`;
      break;
    case 'none':
      body = `<p class="panel__note">PR не меняет экраны консоли, поэтому снимков нет.</p>`;
      break;
    case 'same':
      body = `<p class="panel__note">Экраны не изменились: все 24 снимка совпали с dev.</p>`;
      break;
    case 'failed':
      body = `<p class="panel__note">Не удалось сделать снимки. На готовность к слиянию это не влияет.</p><a class="tc-link" href="#" data-noop>Подробности в GitHub${icon('external', true)}</a>`;
      break;
    case 'expired':
      body = `<p class="panel__note">Снимки удалены: прошло 14 дней после закрытия PR.</p>`;
      break;
    case 'outdated':
      body = `<p class="pairs__old">${chip('Прошлая версия PR', 'warning')}Снимки новой версии готовятся.</p><div class="pairs">${pair('Доска, телефон, светлая тема', phoneShot, phone, true)}</div>`;
      break;
    default:
      body = `<p class="panel__note">Снимки сделаны кодом этого PR, версия ${mono(PR.sha)}.</p><p class="panel__sub">Изменились экраны: 3 из 24</p>
        <div class="pairs">${pair('Доска, телефон, светлая тема', phoneShot, phone)}${pair('Доска, Mac, тёмная тема', macShot, phone)}</div>
        <div><button class="tc-button tc-button--sm" type="button">Показать все экраны (24)</button></div>`;
  }
  const withRec = !['none', 'expired'].includes(kind);
  return `<section class="panel" aria-labelledby="shots-h"><h2 class="panel__title" id="shots-h" tabindex="-1">До и после</h2>${body}
    ${withRec ? `<h3 class="panel__sub">Записи</h3>${recording}` : ''}</section>`;
}

function files(st) {
  if (st.loading) return '';
  const body =
    st.files === 'off'
      ? `<p class="panel__note">Файлы пока выключены.</p>`
      : `<p class="file">${icon('file')}<span class="file__name">board-flicker.mov</span><span class="file__size">4,2 МБ</span><a class="tc-link" href="#" data-noop aria-label="Скачать board-flicker.mov">${icon('download', true)}Скачать</a></p>`;
  return `<section class="panel" aria-labelledby="files-h"><h2 class="panel__title" id="files-h">Файлы</h2>${body}</section>`;
}

function devDetails(base) {
  return `<details class="panel dev"><summary>Подробности для разработчиков${icon('chevron-down')}</summary>
    <p class="dev__line">head ${PR.sha} → ${base}</p><p class="panel__note">Проверка и вердикты (#1106) без изменений.</p></details>`;
}

function sheet(kind) {
  if (!kind) return '';
  const actions =
    kind === 'stale'
      ? `<button class="tc-button" type="button" data-go="ready">Отмена</button><button class="tc-button tc-button--primary" type="button" data-go="stale">Обновить страницу</button>`
      : kind === 'merging'
        ? `<button class="tc-button" type="button" disabled>Отмена</button><button class="tc-button tc-button--primary tc-button--loading" type="button" aria-busy="true"><span class="tc-spinner" aria-hidden="true"></span>Сливаем…</button>`
        : `<button class="tc-button" type="button" data-go="ready">Отмена</button><button class="tc-button tc-button--primary" type="button" data-go="merging">Слить</button>`;
  const error =
    kind === 'stale'
      ? `<p class="tc-confirm__error" role="alert">${icon('alert', true)}Пока окно было открыто, PR изменился. Обновите страницу и проверьте снова.</p>`
      : '';
  return `<div class="tc-scrim"></div><div class="tc-dialog" role="dialog" aria-modal="true" aria-labelledby="sheet-h"${kind === 'merging' ? ' inert' : ''}>
    <span class="tc-grab" aria-hidden="true"></span>
    <h2 class="tc-dialog__title" id="sheet-h" tabindex="-1">Слить PR #${PR.n} в dev?</h2>
    <ul class="tc-confirm__items"><li>PR: ${PR.title}</li><li>Куда: ${mono('dev')}</li><li>Версия: ${mono(PR.sha)}, проверена в ${PR.at}</li></ul>
    <p class="tc-confirm__note">Изменения войдут в dev одним коммитом. Dev-консоль обновится примерно через 4 минуты.</p>
    ${error}<div class="tc-dialog__actions">${actions}</div></div>`;
}

function shell(content) {
  const nav = [
    ['inbox', 'Ждут вас'],
    ['bell', 'Уведомления'],
    ['grid', 'Все проекты'],
    ['chart', 'Аналитика'],
  ]
    .map(([ic, label]) => `<a class="nav__row" href="#" data-noop>${icon(ic)}${label}</a>`)
    .join('');
  return `<div class="shell">
  <nav class="shell__sidebar" aria-label="Разделы">
    <p class="shell__brand">${icon('stack')}Консоль команды</p>
    <div class="nav">${nav}</div>
    <p class="nav__group tc-kicker">Проекты</p>
    <div class="nav"><a class="nav__row" href="#" data-noop>${icon('board')}team-console</a>
      <a class="nav__row nav__sub" href="#" data-noop aria-current="page">Доска</a>
      <a class="nav__row nav__sub" href="#" data-noop>Чат</a>
      <a class="nav__row nav__sub" href="#" data-noop>Решения</a></div>
  </nav>
  <div class="shell__main">
    <header class="topbar"><a class="topbar__btn" href="#" data-noop aria-label="Назад к доске">${icon('chevron-left')}</a><p class="topbar__title">team-console</p><button class="topbar__btn" type="button" aria-label="Ещё">${icon('more')}</button></header>
    <main class="tc-page-grid">${content}</main>
  </div>
  <nav class="tabbar" aria-label="Разделы проекта">
    <a href="#" data-noop aria-current="page">${icon('board')}Доска</a><a href="#" data-noop>${icon('chat')}Чат</a><a href="#" data-noop>${icon('decisions')}Решения</a><a href="#" data-noop>${icon('more')}Ещё</a>
  </nav>
</div>`;
}

function page(st, phone) {
  const base = st.base || 'dev';
  const head = st.loading
    ? `<div class="pr__head"><span class="tc-skeleton" style="height: var(--fs-xl); width: 60%"></span><span class="tc-skeleton" style="height: var(--fs-sm); width: 30%"></span></div>`
    : `<header class="pr__head"><h1 class="pr__title" tabindex="-1"><span class="pr__number">#${PR.n}</span>${PR.title}</h1>
       <div class="pr__meta"><span>${st.head || 'Открыт'} · в ${mono(base)}${id === 'merged' ? ' · 14:07' : ` · проверено в ${PR.at}`}</span>${['stale', 'merged'].includes(id) ? '' : `<button class="tc-button tc-button--sm" type="button" data-go="ready">${icon('refresh', true)}Обновить</button>`}</div></header>`;
  return `<div class="tc-page pr">
    <nav class="pr__crumbs" aria-label="Навигация по PR"><a class="tc-link" href="#" data-noop>${icon('chevron-left', true)}Доска</a><a class="tc-link" href="#" data-noop>Открыть в GitHub${icon('external', true)}</a></nav>
    ${head}
    <div class="pr__layout">
      <aside class="pr__aside" aria-label="Готовность к слиянию" data-pinned>${banner(st.banner)}${card(st)}</aside>
      <div class="pr__main">${summary(st)}${shots(st, phone)}${files(st)}${devDetails(base)}</div>
    </div>
  </div>`;
}

/* ---------------- boot ---------------- */
const q = new URLSearchParams(location.search);
const id = S[q.get('state')] ? q.get('state') : 'ready';
const theme = q.get('theme');
if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
if (q.get('motion') === 'reduce') document.documentElement.dataset.motion = 'reduce';
const device = q.get('device');
const root = document.getElementById('root');
const isShot = q.get('shot') === '1';

function go(next) {
  const params = new URLSearchParams(location.search);
  Object.entries(next).forEach(([k, v]) => (v ? params.set(k, v) : params.delete(k)));
  location.search = params.toString();
}

// The asked device differs from this window: show it in a frame of its size, so its media queries apply.
const wantPhone = device === 'phone' && innerWidth >= 520;
const wantMac = device === 'mac' && innerWidth < 1024;
if (wantPhone || wantMac) {
  const inner = new URLSearchParams(location.search);
  inner.delete('device');
  inner.set('shot', '1');
  const [w, h] = wantPhone ? [390, 844] : [1280, 820];
  root.innerHTML = `<div class="mock-frame"><iframe title="#1556 PR page, ${wantPhone ? 'phone' : 'Mac'}" src="?${inner}" width="${w}" height="${h}"></iframe></div>`;
} else {
  const phone = innerWidth < 520;
  const st = S[id];
  // The sheet is portalled beside the shell, as the CDK overlay container is (above the top and tab bars).
  root.innerHTML = shell(page(st, phone)) + sheet(st.sheet);
  document.title = `#1556 PR · ${st.label}`;
  if (st.sheet) document.documentElement.classList.add('is-locked');

  // PinnedColumn (#507): the column ends at the screen's edge at any scroll position.
  const pinned = document.querySelector('[data-pinned]');
  const measure = () => {
    const top = Math.max(0, pinned.getBoundingClientRect().top);
    pinned.style.setProperty('--tc-pinned-max-h', `${Math.max(0, Math.floor(document.documentElement.clientHeight - top))}px`);
  };
  measure();
  addEventListener('scroll', measure, { passive: true });
  addEventListener('resize', measure, { passive: true });

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-go], [data-noop], [data-shots]');
    if (!target) return;
    event.preventDefault();
    if (target.dataset.go) go({ state: target.dataset.go });
    if (target.hasAttribute('data-shots')) {
      const h = document.getElementById('shots-h');
      h.scrollIntoView({ block: 'start' });
      h.focus();
    }
  });
  root.addEventListener('change', (event) => {
    const wrap = event.target.closest('[data-pair]');
    if (!wrap) return;
    wrap.querySelectorAll('[data-when]').forEach((el) => (el.hidden = el.dataset.when !== event.target.value));
  });
}

if (!isShot) {
  const bar = document.createElement('div');
  bar.className = 'mock-toolbar';
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  bar.innerHTML = `<select aria-label="Состояние" data-k="state">${Object.entries(S).map(([k, v]) => opt(k, v.label, id)).join('')}</select>
    <select aria-label="Тема" data-k="theme">${opt('', 'Тема устройства', theme || '')}${opt('light', 'День', theme)}${opt('dark', 'Ночь', theme)}</select>
    <select aria-label="Устройство" data-k="device">${opt('', 'Это окно', device || '')}${opt('mac', 'Mac 1280', device)}${opt('phone', 'Телефон 390', device)}</select>`;
  document.body.append(bar);
  bar.addEventListener('change', (event) => go({ [event.target.dataset.k]: event.target.value }));
}
