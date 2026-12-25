/** Direction D, «Разбор» by the approved rules of system.md: one queue of what waits, a quiet page beside it, one main action. */
import { NOW, project, projects, team, questions, designs, tasks, runs, chat, chatPrompts, chatWait, chatReply, chatFail, sprintAxis, designMarks, chatMore, projectsMore, pinnedProjects, otherWaiting, notices, decided, questionMore, teamRoles, jobsQueue, jobsEarlier, jobHelp, settingsData, analytics } from './content.js';
import { shot, SIZE } from './shots.js';

export const meta = { id: 'd', name: 'Разбор', line: 'Одна очередь того, что ждёт вас. Ответили, и сразу следующий вопрос.' };

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, [one, few, many]) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const waitsFor = (age) => (age === 'вчера' ? 'ждёт со вчера' : `ждёт ${age}`);
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const money = (n) => `${n.toFixed(2).replace('.', ',')} $`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const clone = (o) => JSON.parse(JSON.stringify(o));
const TIME = NOW.split(', ')[1];
const HOME = project.name;
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const LINK_ITEM = /^\[([^\]]+)\]\(([^)\s]+)\)\s*[—–:-]?\s*(.*)$/;

// One icon set: 20 px grid, 1.6 stroke, round caps and joins, no fills.
const ICON = {
  inbox: '<path d="M3 11.5 5.2 4.5h9.6L17 11.5v3.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 11.5h4a3 3 0 0 0 6 0h4"/>',
  chat: '<path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9.5L6 16.5v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z"/>',
  board: '<path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h8"/>',
  designs: '<rect x="2.5" y="4.5" width="10" height="8" rx="1"/><path d="M5 15.5h5"/><rect x="14.5" y="7.5" width="3.5" height="8" rx="1"/>',
  team: '<circle cx="7.5" cy="7.5" r="2.5"/><path d="M3 15.5c.4-2.4 2.2-3.7 4.5-3.7s4.1 1.3 4.5 3.7"/><circle cx="14" cy="8" r="2"/><path d="M14.2 11.9c1.6.2 2.7 1.3 3 3.1"/>',
  chart: '<path d="M3.5 16.5h13"/><path d="M6 13.5v-3M10 13.5v-7M14 13.5v-5"/>',
  gear: '<path d="M3.5 6.5h7M14.5 6.5h2M3.5 13.5h2M9.5 13.5h7"/><circle cx="12.5" cy="6.5" r="2"/><circle cx="7.5" cy="13.5" r="2"/>',
  more: '<path d="M5 10h.01M10 10h.01M15 10h.01" stroke-width="2.6"/>',
  check: '<path d="M4.5 10.5 8 14l7.5-8"/>',
  undo: '<path d="M7 4.5 3.5 8 7 11.5"/><path d="M3.5 8h8a4.25 4.25 0 0 1 0 8.5H9"/>',
  right: '<path d="M4 10h12M11.5 5.5 16 10l-4.5 4.5"/>',
  left: '<path d="M16 10H4M8.5 5.5 4 10l4.5 4.5"/>',
  downTo: '<path d="M10 4v12M5.5 11.5 10 16l4.5-4.5"/>',
  chev: '<path d="M7.5 5l5 5-5 5"/>',
  down: '<path d="M5.5 8l4.5 4.5L14.5 8"/>',
  close: '<path d="M5 5l10 10M15 5 5 15"/>',
  clock: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.5 1.5"/>',
  warn: '<path d="M10 3.5 17.5 16h-15z"/><path d="M10 8.5v3.5M10 14v.2"/>',
  fail: '<circle cx="10" cy="10" r="6.5"/><path d="M7.7 7.7l4.6 4.6M12.3 7.7l-4.6 4.6"/>',
  ok: '<circle cx="10" cy="10" r="6.5"/><path d="M7 10.2l2.2 2.2L13 8.2"/>',
  you: '<circle cx="10" cy="7" r="3"/><path d="M4 16.5c.6-3 3-4.5 6-4.5s5.4 1.5 6 4.5"/>',
  mac: '<rect x="2.5" y="4" width="15" height="9.5" rx="1"/><path d="M7 16.5h6M10 13.5v3"/>',
  phone: '<rect x="6" y="2.5" width="8" height="15" rx="1.5"/><path d="M9 15h2"/>',
  search: '<circle cx="9" cy="9" r="5"/><path d="M13 13l3.5 3.5"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  minus: '<path d="M4.5 10h11"/>',
  zoom: '<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>',
  pen: '<path d="M4 16l.8-3.4L13.5 4a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L7.4 15.2z"/>',
  retry: '<path d="M16 10a6 6 0 1 1-2-4.5"/><path d="M14.5 2.5V6H11"/>',
  advice: '<path d="M6 3.5h8v13l-4-3-4 3z"/>',
  home: '<path d="M3.5 9.5 10 4l6.5 5.5V16h-13z"/><path d="M8 16v-4h4v4"/>',
  help: '<circle cx="10" cy="10" r="6.5"/><path d="M8.2 8.3a1.9 1.9 0 1 1 2.8 1.7c-.6.4-1 .8-1 1.5M10 13.7v.1"/>',
  out: '<path d="M8 5.5h6.5V12M14.5 5.5l-9 9"/>',
  task: '<rect x="3.5" y="3.5" width="13" height="13" rx="2"/><path d="M7 10.2l2.2 2.2L13 8.2"/>',
  pr: '<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="14.5" r="2"/><circle cx="14" cy="14.5" r="2"/><path d="M6 7.5v5M14 12.5V9a2.5 2.5 0 0 0-2.5-2.5H10"/>',
  pause: '<path d="M7 5v10M13 5v10"/>',
  play: '<path d="M7 4.5v11l8.5-5.5z"/>',
  pin: '<path d="M11.5 3.5 16.5 8.5l-2.2.6-2.4 2.4.3 3.3-1.4 1.4-6.9-6.9 1.4-1.4 3.3.3 2.4-2.4z"/><path d="M7.5 12.5 3.5 16.5"/>',
  marks: '<path d="M3.5 8.5v-3h3M9 5.5h2M3.5 11v2M3.5 15.5v0h3M9 15.5h2M13.5 15.5h1v-3"/><circle cx="14" cy="6.5" r="3"/>',
  sun: '<circle cx="10" cy="10" r="3.2"/><path d="M10 3v1.6M10 15.4V17M3 10h1.6M15.4 10H17M5 5l1.2 1.2M13.8 13.8 15 15M15 5l-1.2 1.2M6.2 13.8 5 15"/>',
  moon: '<path d="M15.5 12.2A6.2 6.2 0 0 1 7.8 4.5a6.2 6.2 0 1 0 7.7 7.7z"/>',
  limit: '<path d="M4 14a6.5 6.5 0 1 1 12 0"/><path d="M10 12.5l3-4.5"/>',
  box: '<path d="M4 7.5h12v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M2.5 4h15v3.5h-15zM8 11h4"/>',
  bell: '<path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5L16 15H4z"/><path d="M8.5 17h3"/>',
  plug: '<path d="M7.5 3v4M12.5 3v4M5 7h10v2.5a5 5 0 0 1-10 0zM10 14.5V17"/>',
  card: '<rect x="3" y="5" width="14" height="10.5" rx="1.5"/><path d="M3 8.5h14M6 12.5h3"/>',
  projects: '<rect x="3.5" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="11" y="3.5" width="5.5" height="5.5" rx="1"/><rect x="3.5" y="11" width="5.5" height="5.5" rx="1"/><rect x="11" y="11" width="5.5" height="5.5" rx="1"/>',
};
const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 20 20" aria-hidden="true">${ICON[name]}</svg>`;

const NAV = [['home', 'Сегодня', 'home'], ['questions', 'Ждут вас', 'inbox'], ['chat', 'Чат', 'chat'], ['board', 'Доска', 'board'], ['team', 'Команда', 'team'], ['designs', 'Дизайн', 'designs'], ['analytics', 'Аналитика', 'chart'], ['settings', 'Настройки', 'gear']];
const TABS = ['questions', 'chat', 'board', 'designs'];
const TPL = { home: 'doc', analytics: 'doc', questions: 'queue', designs: 'queue', chat: 'rail', board: 'rail', team: 'rail', settings: 'settings' };
const KIND = { decision: 'Решение', design: 'Дизайн', action: 'Действие', release: 'Выпуск' };
const LANES = [['blocked', 'Блокеры'], ['doing', 'В работе'], ['review', 'Ревью'], ['next', 'Дальше'], ['done', 'Готово']];
const GROUPS = [['waits', 'Ждут вас'], ['working', 'В работе'], ['approved', 'Утверждено'], ['merged', 'Влито']];
const PERIODS = [['week', '7 дней'], ['month', '30 дней'], ['sprint', 'Спринт']];
const SECTIONS = [['setup', 'Подключение', 'plug'], ['team', 'Команда', 'team'], ['budget', 'Бюджет', 'card'], ['notify', 'Уведомления', 'bell'], ['archive', 'Архив', 'box']];
const UNDO_MS = 10000;
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const WHAT = { home: 'сводку', questions: 'вопросы', chat: 'чат', board: 'доску', designs: 'дизайны', team: 'команду', analytics: 'аналитику', settings: 'настройки' };
const ALL_PROJECTS = [...projects, ...projectsMore].map((p) => ({ ...p, pinned: pinnedProjects.includes(p.name) })).sort((a, b) => Number(b.pinned) - Number(a.pinned));
const FOCUSABLE = 'button:not(:disabled):not([hidden]), a[href], input:not(:disabled), select, textarea, [tabindex="0"]';

export function mount(root, state) {
  let cur = { ...state };
  const app = document.createElement('div');
  app.className = 'app';
  app.style.setProperty('--undo', `${UNDO_MS}ms`);
  app.innerHTML = '<header class="top"></header><div class="body"><aside class="list"></aside><main class="pane"></main><aside class="side"></aside></div><nav class="tabs" aria-label="Разделы"></nav><div class="toast" role="status" aria-live="polite"></div><div class="layer" hidden></div><p class="vh" role="status" aria-live="polite" data-say></p>';
  root.append(app);
  const [top, body, tabs, toast, layer, sayEl] = app.children;
  const [list, pane, side] = body.children;
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const moving = () => cur.motion !== 'off';
  const narrow = () => app.clientWidth < 900;
  const wide = () => app.clientWidth >= 1500;
  const roomy = () => app.clientWidth >= 1000;
  /** Room for the list of changes beside the picture without shrinking it below reading size. */
  const beside = () => app.clientWidth >= 1200;
  const scale = () => app.getBoundingClientRect().width / app.offsetWidth || 1;
  const say = (text) => { sayEl.textContent = ''; later(() => { sayEl.textContent = text; }, 30); };

  // ---------- state ----------
  const fresh = () => ({
    answered: new Map(), gone: new Set(), pending: null, sel: null, qOpen: false, picked: {}, reloading: false,
    view: 'wait', projFilter: true, nSel: null, decSel: null, read: new Set(), findDec: '',
    msgs: [...chat, ...chatMore].map((m) => ({ ...m })), wait: null, draft: '', linksOpen: new Set(), newReply: false,
    openTask: null, doneOpen: false, adding: false, added: [],
    dSel: designs.find((d) => d.state === 'waits')?.key ?? null, dOpen: false, dFirst: false, dBack: null, mode: 'now', dev: null, zoom: false, keys: false, marks: true, fold: {}, query: '', form: null, notes: {}, dState: {}, asked: new Set(),
    role: null, teamView: 'list', paused: false, started: false, fixed: false, openJob: null, ranNow: new Set(),
    period: 'sprint', table: {},
    sec: 'setup', sOpen: false, set: clone(settingsData.form), saved: clone(settingsData.form), repoFind: '', justSaved: false, archived: false,
  });
  let ui = fresh();
  // What survives a change of scene: the open layer, the chosen project and the theme belong to the shell of the console.
  const shell = { layer: null, proj: HOME, over: null, hiddenNav: [] };

  // The error scene of the chat is a failed reply and of the team a runner that went away: the rest of the project is known.
  const known = () => cur.scene === 'normal' || (cur.scene === 'error' && (cur.screen === 'chat' || cur.screen === 'team'));
  const pool = () => (ui.projFilter ? questions : [...questions, ...otherWaiting]);
  const rows = () => (known() ? pool().filter((q) => !ui.gone.has(q.id)) : []);
  const left = () => (known() ? pool().filter((q) => !ui.answered.has(q.id)) : []);
  const qOf = (id) => [...questions, ...otherWaiting].find((q) => q.id === Number(id));
  const dOf = (key) => designs.find((d) => d.key === key);
  const dState = (d) => ui.dState[d.key] ?? d.state;
  const groupOf = (d) => { const s = dState(d); return s === 'nopics' || s === 'rejected' ? 'working' : s; };
  const waiting = () => designs.filter((d) => dState(d) === 'waits');
  const elsewhere = () => shell.proj !== HOME || shell.over === 'projects';
  const deep = () => narrow() && !elsewhere() && ((cur.screen === 'questions' && ui.qOpen) || (cur.screen === 'designs' && ui.dOpen) || (cur.screen === 'settings' && ui.sOpen));

  // ---------- motion ----------
  const anim = (el, frames, ms, more = {}) => (el && moving() ? el.animate(frames, { duration: ms, easing: EASE, fill: 'backwards', ...more }) : null);
  const ENTER = {
    next: [[{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], 320],
    swap: [[{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], 200],
    push: [[{ opacity: 0, transform: 'translateX(32px)' }, { opacity: 1, transform: 'none' }], 320],
    pop: [[{ opacity: 0, transform: 'translateX(-32px)' }, { opacity: 1, transform: 'none' }], 200],
  };
  const RISE = [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }];
  const DROP = [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }];
  /** Rows keep their old place for a moment, then settle into the new one (transform only). */
  function settle(el, change) {
    const k = scale();
    const before = new Map([...el.querySelectorAll('[data-key]')].map((r) => [r.dataset.key, r.getBoundingClientRect().top]));
    change();
    if (!moving()) return;
    el.querySelectorAll('[data-key]').forEach((r) => {
      const was = before.get(r.dataset.key);
      if (was == null) { anim(r, [{ opacity: 0 }, { opacity: 1 }], 200); return; }
      const d = (was - r.getBoundingClientRect().top) / k;
      if (Math.abs(d) > 1) anim(r, [{ transform: `translateY(${d}px)` }, { transform: 'none' }], 320);
    });
  }

  // ---------- shared pieces ----------
  const notice = (title, text, actions = '', mark = '') => `<div class="state" data-enter>${mark}<h1 tabindex="-1">${esc(title)}</h1><p>${esc(text)}</p>${actions ? `<div class="state-act">${actions}</div>` : ''}</div>`;
  const btn = (act, label, { arg = '', kind = 'quiet', ic = '', attrs = '' } = {}) => `<button type="button" class="btn ${kind}" data-act="${act}"${arg !== '' ? ` data-arg="${esc(arg)}"` : ''} ${attrs}>${ic ? icon(ic) : ''}<span>${esc(label)}</span></button>`;
  const errorState = () => notice(`Не удалось загрузить ${WHAT[cur.screen]}`, 'GitHub или консоль не ответили. Ничего не потеряно: ответы и сообщения хранятся у команды.', btn('retry', 'Повторить', { kind: 'main', ic: 'retry' }), icon('warn', 'mark bad'));
  const sk = (n, cls = '') => `<div class="sk ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>`;
  const loadingScene = () => cur.scene === 'loading' || ui.reloading;
  const failed = () => cur.scene === 'error' && !ui.reloading && cur.screen !== 'chat' && cur.screen !== 'team';
  const seg = (name, items, value, label, cls = '') => `<div class="seg ${cls}" role="group" aria-label="${label}">${items.map(([v, t, ic]) => `<button type="button" data-act="${name}" data-arg="${v}" aria-pressed="${v === value}">${ic ? icon(ic) : ''}<span>${t}</span></button>`).join('')}</div>`;
  const live = (on = true, cls = '') => `<i class="live${on && moving() ? ' on' : ''}${on ? '' : ' idle'} ${cls}" aria-hidden="true"></i>`;
  const facts = (items) => `<ul class="facts">${items.map(([k, v]) => `<li><span>${k}</span><span>${v}</span></li>`).join('')}</ul>`;
  const resources = () => (cur.scene === 'empty' ? '<p class="none">Появятся после первого задания команды.</p>' : facts([['Раннер', teamKind() === 'stopped' ? `<span class="bad">Mac mini не на связи</span>` : esc(project.runner)], ['Лимит', `<span class="num">${esc(project.limit)}</span>`], ['Расходы', `<span class="num">${esc(project.cost)}</span>`]]));

  /** The receipt replaces the action bar: what was recorded, undo while the window is open, then the way on. */
  function receipt(id, nextLabel, nextAct) {
    const p = ui.pending?.id === id ? ui.pending : null;
    const text = ui.answered.get(id);
    return `<div class="receipt" data-receipt="${id}">${icon('check', 'draw')}<p class="receipt-t"><strong>Ответ записан: ${esc(lower(text))}</strong><span>${p ? 'Команда получит ответ через несколько секунд.' : 'Команда получила ответ.'}</span></p>
      ${p ? btn('undo', 'Отменить', { ic: 'undo' }) : ''}${btn(nextAct, nextLabel, { kind: 'main', ic: 'right', attrs: 'data-next' })}
      ${p ? `<i class="drain" style="--el:${Date.now() - p.at}ms"></i>` : ''}</div>`;
  }

  /** Markdown of a reply: paragraphs, «### » headings, «- » lists and **bold**. A list of links becomes link rows. Escapes first. */
  function md(text, key) {
    return text.split('\n\n').map((block, n) => {
      if (block.startsWith('### ')) return `<h3>${inline(block.slice(4))}</h3>`;
      const lines = block.split('\n');
      if (!lines.every((l) => l.startsWith('- '))) return `<p>${inline(block)}</p>`;
      const links = lines.map((l) => l.slice(2).match(LINK_ITEM));
      return lines.length >= 3 && links.every(Boolean) ? linkRows(links, `${key}-${n}`) : `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    }).join('');
  }
  /** What a link of a reply points at: an object of this project gets its icon and number, an outside page its site. */
  function linkTarget(href) {
    const [kind, id] = href.split(':');
    if (kind === 'q' && qOf(id)) return { ic: 'inbox', tag: `Вопрос #${id}` };
    if (kind === 'design' && dOf(id)) return { ic: 'designs', tag: `Дизайн #${dOf(id).issue}` };
    if (kind === 'task') return { ic: 'task', tag: `Задача #${id}` };
    if (kind === 'pr') return { ic: 'pr', tag: `PR #${id}` };
    if (/^https:\/\//.test(href)) return { ic: 'out', site: href.split('/')[2] };
    return null;
  }
  function linkRows(links, key) {
    const open = ui.linksOpen.has(key); const shown = links.length > 6 && !open ? links.slice(0, 5) : links;
    const row = ([, title, href, note]) => {
      const t = linkTarget(href); if (!t) return `<li class="lrow plain"><span class="lrow-t">${esc(title)}</span><span class="lrow-d">${esc(note)}</span></li>`;
      const inner = `${icon(t.ic)}<span class="lrow-t">${esc(title)}</span><span class="lrow-k num">${esc(t.site ?? t.tag)}</span>${note ? `<span class="lrow-d">${inline(note.charAt(0).toUpperCase() + note.slice(1))}</span>` : ''}`;
      return `<li>${t.site ? `<a class="lrow" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : `<button type="button" class="lrow" data-act="follow" data-arg="${esc(href)}">${inner}</button>`}</li>`;
    };
    return `<ul class="lrows" data-links="${key}">${shown.map(row).join('')}</ul>${shown.length < links.length ? `<p class="lrows-more"><button type="button" class="link" data-act="more-links" data-arg="${key}">Показать ещё ${links.length - shown.length}${icon('down')}</button></p>` : ''}`;
  }

  // ---------- top bar, tabs and what floats above the page ----------
  function navItem([id, label, ic], where) {
    const n = left().length; const on = id === cur.screen;
    return `<button type="button" data-act="nav" data-arg="${id}" data-nav="${where}"${on ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span>${id === 'questions' && n ? `<b class="count" aria-label="${n} ${plural(n, ['ждёт', 'ждут', 'ждут'])}">${n}</b>` : ''}</button>`;
  }
  function paintTop() {
    const name = shell.over === 'projects' ? 'Все проекты' : shell.proj;
    const open = (kind) => (shell.layer?.kind === kind ? 'true' : 'false');
    top.innerHTML = `<button type="button" class="proj" data-act="layer" data-arg="switcher" aria-haspopup="dialog" aria-expanded="${open('switcher')}"><span class="vh">Проект: </span><span class="proj-n">${esc(name)}</span>${icon('down')}</button>
      <nav aria-label="Разделы">${NAV.map((n) => navItem(n, 'top')).join('')}<button type="button" class="nav-more" data-act="layer" data-arg="more" aria-haspopup="menu" aria-expanded="${open('more')}" hidden><span>Ещё</span>${icon('down')}</button></nav>
      <button type="button" class="top-state" data-act="nav" data-arg="team">${teamDot()}<span>${esc(teamWord())}</span></button>
      <button type="button" class="acct" data-act="layer" data-arg="account" aria-haspopup="menu" aria-expanded="${open('account')}" aria-label="Аккаунт" title="Аккаунт">${icon('you')}</button>`;
    const inMore = !TABS.includes(cur.screen);
    tabs.innerHTML = `${NAV.filter(([id]) => TABS.includes(id)).map((n) => navItem(n, 'tab')).join('')}<button type="button" data-act="layer" data-arg="more" aria-haspopup="dialog" aria-expanded="${open('more')}"${inMore ? ' aria-current="page"' : ''}>${icon('more')}<span>Ещё</span></button>`;
    fitNav();
  }
  /** Sections that do not fit leave the bar from the right and wait in «Ещё». */
  function fitNav() {
    const nav = top.querySelector('nav'); if (!nav) return;
    const items = [...nav.querySelectorAll('[data-nav]')]; const more = nav.querySelector('.nav-more');
    items.forEach((b) => { b.hidden = false; }); more.hidden = true;
    let i = items.length;
    if (!narrow()) while (nav.scrollWidth > nav.clientWidth + 1 && i > 1) { more.hidden = false; i -= 1; items[i].hidden = true; }
    shell.hiddenNav = items.slice(i).map((b) => b.dataset.arg);
    if (shell.hiddenNav.includes(cur.screen)) more.setAttribute('aria-current', 'page');
  }

  const projRow = (p, i, active) => {
    const mine = p.name === HOME ? left().length : p.waiting; const here = p.name === shell.proj && shell.over !== 'projects';
    return `<li role="option" id="d-sw-${i}" class="sw-row${i === active ? ' on' : ''}" aria-selected="${i === active}" data-act="pick-proj" data-arg="${esc(p.name)}"${here ? ' aria-current="true"' : ''}>
      <span class="sw-n">${esc(p.name)}${p.pinned ? `${icon('pin')}<span class="vh">, закреплён</span>` : ''}</span>
      <span class="sw-w num">${mine ? `<b class="count">${mine}</b> ${plural(mine, ['ждёт', 'ждут', 'ждут'])} вас` : 'ничего не ждёт'}</span>
      <span class="sw-s${p.stopped ? ' bad' : ''}">${p.stopped ? icon('fail') : ''}${esc(p.state)} · ${esc(lower(p.line))}</span>${here ? `${icon('check', 'sw-c')}<span class="vh">Текущий проект</span>` : ''}</li>`;
  };
  const swFound = () => { const f = (shell.layer?.find ?? '').trim().toLowerCase(); return ALL_PROJECTS.filter((p) => !f || p.name.includes(f)); };
  function swList() {
    const found = swFound(); const active = shell.layer.active ?? 0;
    if (!found.length) return `<li class="sw-none" role="presentation">Проекта «${esc(shell.layer.find)}» нет.</li>`;
    const firstLoose = found.findIndex((p) => !p.pinned);
    return found.map((p, i) => `${i === 0 && p.pinned ? '<li class="sw-g" role="presentation">Закреплённые</li>' : ''}${i === firstLoose && firstLoose > 0 ? '<li class="sw-g" role="presentation">Остальные</li>' : ''}${projRow(p, i, active)}`).join('');
  }
  const themeSeg = () => `<div class="menu-row"><span id="d-theme">Тема</span>${seg('theme', [['light', 'Светлая', 'sun'], ['dark', 'Тёмная', 'moon']], cur.theme, 'Тема')}</div>`;
  const menuItem = (act, arg, ic, label, more = '') => `<button type="button" class="mi" role="menuitem" data-act="${act}" data-arg="${arg}"${more}>${icon(ic)}<span>${label}</span></button>`;
  const dialog = (title, text, actions, extra = '') => `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="d-dlg-t"><h2 id="d-dlg-t" tabindex="-1">${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${extra}<div class="dlg-act">${actions}</div></div>`;
  const meter = (label, part, text) => `<div class="meter"><p><span>${label}</span><span class="num">${text}</span></p><div class="prog" role="img" aria-label="${label}: ${text}"><i style="--p:${part}"></i></div></div>`;
  function layerHtml() {
    const l = shell.layer; const phone = narrow();
    if (l.kind === 'switcher') return `<div class="${phone ? 'sheet' : 'pop'} projs" role="dialog" aria-label="Проекты">
      <label class="find">${icon('search')}<span class="vh">Найти проект</span><input type="search" placeholder="Найти проект" data-in="sw-find" role="combobox" aria-expanded="true" aria-controls="d-sw-list" aria-autocomplete="list" autocomplete="off" value="${esc(l.find ?? '')}"></label>
      <ul id="d-sw-list" role="listbox" aria-label="Проекты">${swList()}</ul>
      <div class="pop-foot"><button type="button" class="mi" data-act="all-projects">${icon('projects')}<span>Все проекты</span></button><button type="button" class="mi" data-act="dialog" data-arg="add-project">${icon('plus')}<span>Добавить проект</span></button></div></div>`;
    if (l.kind === 'more' && !phone) return `<div class="pop menu" role="menu" aria-label="Ещё разделы">${NAV.filter(([id]) => shell.hiddenNav.includes(id)).map(([id, label, ic]) => menuItem('nav', id, ic, label, id === cur.screen ? ' aria-current="page"' : '')).join('')}</div>`;
    const account = `${menuItem('dialog', 'limits', 'limit', 'Лимиты')}${menuItem('dialog', 'account', 'you', 'Настройки аккаунта')}${themeSeg()}`;
    if (l.kind === 'more') return `<div class="sheet menu" role="dialog" aria-label="Ещё"><div class="sheet-g" role="menu" aria-label="Разделы проекта">${NAV.filter(([id]) => !TABS.includes(id)).map(([id, label, ic]) => menuItem('nav', id, ic, id === 'settings' ? 'Настройки проекта' : label, id === cur.screen ? ' aria-current="page"' : '')).join('')}</div><div class="sheet-g" role="menu" aria-label="Аккаунт">${account}</div></div>`;
    if (l.kind === 'account') return `<div class="pop menu right" role="menu" aria-label="Аккаунт"><p class="menu-h" role="presentation"><strong>Владелец</strong><span>owner@example.com</span></p>${account}</div>`;
    if (l.kind === 'role') return `<div class="sheet" role="dialog" aria-label="Роль">${roleDetails(l.role)}</div>`;
    if (l.kind === 'limits') return dialog('Лимиты', '', btn('close-layer', 'Понятно', { kind: 'main' }), `${meter('За 5 часов', 0.41, '41 %')}${meter('За неделю', 0.63, '63 %')}<p class="dlg-note">Лимит за 5 часов обновится в 16:40. ${esc(project.runner)}, одновременно идёт не больше двух заданий.</p>`);
    if (l.kind === 'connect') return dialog('Подключение GitHub', 'В прототипе подключение не выполняется. В консоли здесь откроется GitHub, где вы выбираете репозиторий и ставите приложение.', btn('close-layer', 'Понятно', { kind: 'main' }));
    if (l.kind === 'acct-settings') return dialog('Настройки аккаунта', 'В прототипе этот экран не открывается. В консоли здесь подключение GitHub, раннеры, уведомления на этом устройстве и язык.', btn('close-layer', 'Понятно', { kind: 'main' }));
    if (l.kind === 'add-project') return dialog('Добавить проект', 'В прототипе новый проект не создаётся. В консоли здесь вы выбираете репозиторий на GitHub, и команда начинает с вопроса о цели.', btn('close-layer', 'Понятно', { kind: 'main' }));
    if (l.kind === 'guard') return dialog('Сохранить изменения?', `Вы изменили настройки проекта (${changed().map(lower).join(', ')}) и не сохранили их.`, `${btn('close-layer', 'Остаться')}<span class="push"></span>${btn('guard-drop', 'Не сохранять')}${btn('guard-save', 'Сохранить', { kind: 'main', attrs: invalid().length ? 'disabled' : '' })}`);
    if (l.kind === 'archive') return `<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="d-dlg-t" data-form="archive" novalidate><h2 id="d-dlg-t" tabindex="-1">Архивировать ${esc(HOME)}?</h2><p>Команда остановится, задания из очереди отменятся. Задачи, дизайны и решения останутся, и проект можно вернуть в любой момент.</p>
      <div class="f${l.error ? ' bad' : ''}"><label for="d-arch">Чтобы подтвердить, введите имя проекта</label><input class="in" id="d-arch" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" data-in="archive-name" value="${esc(l.text ?? '')}" aria-describedby="d-arch-e"${l.error ? ' aria-invalid="true"' : ''}><p class="f-err" id="d-arch-e"${l.error ? '' : ' hidden'}>${icon('fail')}<span>Имя не совпадает. Введите ${esc(HOME)}.</span></p></div>
      <div class="dlg-act">${btn('close-layer', 'Отмена')}<button type="submit" class="btn danger-fill"><span>Архивировать</span></button></div></form>`;
    return '';
  }
  /** What opened the layer, found again after a repaint of the bar. */
  const opener = (l) => (l.sel ? [...app.querySelectorAll(l.sel)].find((el) => el.offsetParent && !layer.contains(el)) : null) ?? (l.from?.isConnected ? l.from : null);
  function paintLayer(focus) {
    const l = shell.layer;
    layer.hidden = !l;
    if (!l) { layer.innerHTML = ''; return; }
    const floating = l.kind === 'switcher' || l.kind === 'more' || l.kind === 'account';
    layer.dataset.kind = floating && !narrow() ? 'pop' : floating || l.kind === 'role' ? 'sheet' : 'dialog';
    layer.innerHTML = `<div class="scrim" data-act="close-layer"></div>${layerHtml()}`;
    const box = layer.lastElementChild;
    if (layer.dataset.kind === 'pop') {
      const k = scale(); const a = opener(l)?.getBoundingClientRect(); const host = app.getBoundingClientRect();
      if (a) { const x = (a.left - host.left) / k; box.style.top = `${(a.bottom - host.top) / k + 6}px`; if (box.classList.contains('right')) box.style.right = `${Math.max(8, app.clientWidth - (a.right - host.left) / k)}px`; else box.style.left = `${Math.max(8, Math.min(x, app.clientWidth - box.offsetWidth - 8))}px`; }
    }
    if (!focus) return;
    (box.querySelector('input:not([type=checkbox])') ?? (layer.dataset.kind === 'dialog' ? box.querySelector('h2') : box.querySelector(FOCUSABLE)))?.focus();
    if (layer.dataset.kind === 'pop') anim(box, DROP, 200); else if (layer.dataset.kind === 'sheet') anim(box, [{ transform: 'translateY(100%)' }, { transform: 'none' }], 320); else anim(box, RISE, 200);
    anim(layer.firstElementChild, [{ opacity: 0 }, { opacity: 1 }], 200);
  }
  function openLayer(kind, more = {}) {
    const from = shell.layer?.from ?? root.activeElement;
    shell.layer = { kind, from, sel: shell.layer?.sel ?? (from?.dataset?.act ? `[data-act="${from.dataset.act}"]${from.dataset.arg ? `[data-arg="${CSS.escape(from.dataset.arg)}"]` : ''}` : null), ...more };
    paintTop(); paintLayer(true);
  }
  /** Closing gives the focus back to what opened the layer, even if the page was repainted meanwhile. */
  function closeLayer(refocus = true) {
    const l = shell.layer; if (!l) return;
    shell.layer = null; paintLayer(); paintTop();
    if (!refocus) return;
    opener(l)?.focus();
  }
  /** Keys inside a layer: Esc closes, Tab stays inside, arrows walk a menu or the project list. */
  function layerKey(e) {
    const l = shell.layer; const box = layer.lastElementChild;
    if (e.key === 'Escape') { e.preventDefault(); closeLayer(); return; }
    if (e.key === 'Tab') {
      const all = [...box.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent); if (!all.length) { e.preventDefault(); return; }
      const first = all[0]; const last = all[all.length - 1]; const at = root.activeElement;
      if (e.shiftKey && (at === first || !box.contains(at))) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (l.kind === 'switcher' && e.target.dataset.in === 'sw-find') {
      const found = swFound(); if (!found.length) return;
      if (step || e.key === 'Home' || e.key === 'End') {
        if (e.key === 'Home' || e.key === 'End') { if (e.target.value) return; l.active = e.key === 'Home' ? 0 : found.length - 1; } else l.active = ((l.active ?? 0) + step + found.length) % found.length;
        e.preventDefault(); markActive();
      } else if (e.key === 'Enter') { e.preventDefault(); acts['pick-proj'](found[l.active ?? 0].name); }
      return;
    }
    const items = [...box.querySelectorAll('.mi, .seg button')].filter((el) => el.offsetParent); const i = items.indexOf(root.activeElement);
    if (step && items.length) { e.preventDefault(); items[(i + step + items.length) % items.length].focus(); }
    else if (e.key === 'Home' && items.length) { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End' && items.length) { e.preventDefault(); items[items.length - 1].focus(); }
  }
  function markActive() {
    const l = shell.layer; const input = layer.querySelector('[data-in="sw-find"]');
    layer.querySelectorAll('.sw-row').forEach((r, i) => { const on = i === (l.active ?? 0); r.classList.toggle('on', on); r.setAttribute('aria-selected', String(on)); if (on) { input?.setAttribute('aria-activedescendant', r.id); r.scrollIntoView({ block: 'nearest' }); } });
  }
  /** Leaving a form with unsaved changes asks first. */
  function leave(then) { if (cur.screen === 'settings' && changed().length) openLayer('guard', { then }); else then(); }

  // ---------- «Ждут вас»: the list and its three views ----------
  function inboxRow(q, compact = false) {
    const done = ui.answered.has(q.id);
    const metaLine = [!compact && !ui.projFilter ? q.project ?? HOME : null, KIND[q.kind], ...q.tags.filter((t) => t !== 'Нужны вы'), waitsFor(q.age)].filter(Boolean).join(' · ');
    return `<li data-key="q${q.id}"><button type="button" class="row${done ? ' done' : ''}" data-act="open-q" data-arg="${q.id}"${!compact && ui.sel === q.id && cur.screen === 'questions' && (!narrow() || ui.qOpen) ? ' aria-current="true"' : ''}>
      <span class="row-mark" aria-hidden="true">${done ? icon('check') : '<i></i>'}</span>
      <span class="row-t">${esc(q.title)}</span>
      <span class="row-m">${done ? esc(ui.answered.get(q.id)) : esc(metaLine)}${!done && q.blocks ? ` · держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}` : ''}</span></button></li>`;
  }
  const news = () => (known() ? notices : []);
  const unread = () => news().some((n) => n.unread && !ui.read.has(n.id));
  /** Today's answers come first, then the log. The search looks in the question and in the answer. */
  function decisions() {
    if (!known()) return [];
    const today = [...ui.answered].filter(([id]) => ui.pending?.id !== id).map(([id, text]) => ({ id, at: 'сегодня', title: qOf(id)?.title ?? designs.find((d) => d.issue === id)?.title ?? `#${id}`, answer: text, today: true })).reverse();
    const f = ui.findDec.trim().toLowerCase();
    return [...today, ...decided].filter((d) => !f || `${d.title} ${d.answer} ${d.id}`.toLowerCase().includes(f.replace('#', '')));
  }
  const decRows = () => { const all = decisions(); return all.length ? `<ul class="rows" aria-label="Решения">${all.map((d) => `<li data-key="dec${d.id}"><button type="button" class="row read" data-act="open-dec" data-arg="${d.id}"${ui.decSel === d.id && (!narrow() || ui.qOpen) ? ' aria-current="true"' : ''}><span class="row-mark" aria-hidden="true">${icon('check')}</span><span class="row-t">${esc(d.title)}</span><span class="row-m">${esc(d.answer)} · ${esc(d.at)}</span></button></li>`).join('')}</ul>` : `<p class="none pad">${ui.findDec ? `Ничего не найдено по запросу «${esc(ui.findDec)}».` : 'Решений пока нет.'}</p>`; };
  function inboxList() {
    const head = (sub) => `<div class="list-h"><h2>Ждут вас</h2>${sub ? `<p class="num">${sub}</p>` : ''}</div>`;
    if (loadingScene()) return `${head('')}${sk(6, 'sk-rows')}`;
    if (failed()) return `${head('')}<p class="none pad">Список не загрузился.</p>`;
    const n = left().length;
    const filter = ui.projFilter
      ? `<span class="chip">${esc(HOME)}<button type="button" data-act="unfilter" aria-label="Убрать фильтр по проекту ${esc(HOME)}" title="Показать все проекты">${icon('close')}</button></span>`
      : `<span class="filter-all">Все проекты</span><button type="button" class="link" data-act="refilter">Только ${esc(HOME)}</button>`;
    const tools = `<div class="list-tools">${seg('view', [['wait', `Ждут${n ? ` <b class="count">${n}</b>` : ''}`], ['info', `К сведению${unread() ? '<i class="dot"></i><span class="vh">, есть новое</span>' : ''}`], ['done', 'Решено']], ui.view, 'Что показать', 'fill')}<div class="filter">${filter}</div></div>`;
    if (ui.view === 'info') return `${head('')}${tools}${news().length ? `<ul class="rows" aria-label="К сведению">${news().map((x) => { const fresh = x.unread && !ui.read.has(x.id); return `<li data-key="${x.id}"><button type="button" class="row${fresh ? '' : ' read'}" data-act="open-n" data-arg="${x.id}"${ui.nSel === x.id && (!narrow() || ui.qOpen) ? ' aria-current="true"' : ''}><span class="row-mark" aria-hidden="true">${fresh ? '<i></i>' : ''}</span><span class="row-t">${esc(x.title)}</span><span class="row-m num">${fresh ? 'Новое · ' : ''}${esc(x.at)}</span></button></li>`; }).join('')}</ul>` : '<p class="none pad">Событий пока нет.</p>'}`;
    if (ui.view === 'done') return `${head('')}${tools}<label class="find">${icon('search')}<span class="vh">Найти решение</span><input type="search" placeholder="Найти решение" data-in="find-dec" value="${esc(ui.findDec)}" autocomplete="off"></label><div class="groups">${decRows()}</div>`;
    return `${head(n ? `${plural(n, ['остался', 'осталось', 'осталось'])} ${n}` : '')}${tools}
      ${narrow() && n ? `<div class="list-lead">${btn('in-turn', `Ответить по очереди · ${n}`, { kind: 'main' })}</div>` : ''}
      ${rows().length ? `<ul class="rows" aria-label="Вопросы команды">${rows().map((q) => inboxRow(q)).join('')}</ul>` : narrow() ? allDone() : '<p class="none pad">Очередь пуста.</p>'}`;
  }
  function allDone() {
    const decidedNow = ui.answered.size;
    return notice('Всё разобрано', `${decidedNow ? `Команда получила ${decidedNow} ${plural(decidedNow, ['ответ', 'ответа', 'ответов'])} и продолжает работу.` : 'Команда ни о чём не спрашивает.'} Новые вопросы появятся здесь.`, `${btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' })}${decidedNow ? btn('view', 'Что вы решили', { arg: 'done' }) : btn('nav', 'Написать PM', { arg: 'chat' })}`, icon('check', 'mark draw'));
  }

  // ---------- «Сегодня»: the digest ----------
  const teamRows = () => `<ul class="team">${team.map((t) => `<li>${live(t.live && !ui.paused)}<span class="team-r">${esc(t.role)}</span><span class="team-d">${esc(t.doing)}</span></li>`).join('')}</ul>`;
  const progress = () => `<div class="prog" role="img" aria-label="Готово ${project.done} из ${project.total}"><i style="--p:${project.done / project.total}"></i></div>`;
  /** The sprint as one line: a tick a day, the past thick, today a pointer, the demo a diamond, the goal a flag. */
  function axis() {
    const a = sprintAxis; const end = a.demo == null ? a.sprintEnd : a.days;
    const pct = (d) => `${(d / end) * 100}%`;
    const text = `${project.sprint}: сегодня ${a.todayDate}${a.demo == null ? '' : `, демо ${project.demo} (${project.demoIn})`}${a.goal <= end ? `, цель до ${a.goalDate}` : ''}`;
    return `<section class="axis-sec"><p class="axis-cap"><strong>${esc(project.sprint)}</strong>${a.demo == null ? '' : ` · демо ${esc(project.demo)}, ${esc(project.demoIn)}`} · цель до ${esc(a.goalDate)}</p>
      <div class="axis" role="img" aria-label="${esc(text)}">
        <span class="ax-line">${Array.from({ length: end + 1 }, (_, d) => `<i class="ax-t${a.weeks.some(([w]) => w === d) || d === 0 ? ' wk' : ''}" style="left:${pct(d)}"></i>`).join('')}<i class="ax-past" style="width:${pct(a.today)}"></i></span>
        <span class="ax-wk" style="left:0"><b>${a.start}</b></span>${a.weeks.filter(([d]) => d < end).map(([d, t]) => `<span class="ax-wk" style="left:${pct(d)}"><b>${t}</b></span>`).join('')}
        <span class="ax-ev ax-now" style="left:${pct(a.today)}"><b>сегодня</b><i></i></span>
        ${a.demo == null ? '' : `<span class="ax-ev ax-demo" style="left:${pct(a.demo)}"><b>демо ${esc(project.demo)}<span class="ax-x">, ${esc(project.demoIn)}</span></b><i></i></span>`}
        ${a.goal <= end ? `<span class="ax-ev ax-goal" style="left:${pct(a.goal)}"><b>цель<span class="ax-x">: ${esc(a.goalDate)}</span></b><i></i></span>` : ''}</div></section>`;
  }
  /** Labels of the axis never touch: a later one that would touch the earlier one goes below the line; week dates give way. */
  function fitAxis() {
    const ax = pane.querySelector('.axis'); if (!ax) return;
    const k = scale(); const box = ax.getBoundingClientRect(); const gap = 10 * k;
    const edge = { top: -Infinity, low: -Infinity }; const lowered = [];
    ax.querySelectorAll('.ax-ev').forEach((ev) => {
      const b = ev.querySelector('b'); ev.classList.remove('low', 'short'); b.style.translate = '';
      let r = b.getBoundingClientRect();
      const shift = r.left < box.left ? box.left - r.left : r.right > box.right ? box.right - r.right : 0;
      if (shift) { b.style.translate = `${shift / k}px 0`; r = b.getBoundingClientRect(); }
      if (r.left >= edge.top + gap) { edge.top = r.right; return; }
      ev.classList.add('low'); if (r.left < edge.low + gap) ev.classList.add('short');
      r = b.getBoundingClientRect(); edge.low = r.right; lowered.push(r);
    });
    let last = -Infinity;
    ax.querySelectorAll('.ax-wk').forEach((w) => {
      w.hidden = false; const b = w.querySelector('b'); b.style.translate = '';
      let r = b.getBoundingClientRect(); if (r.left < box.left) { b.style.translate = `${(box.left - r.left) / k}px 0`; r = b.getBoundingClientRect(); }
      if (r.right > box.right || r.left < last + gap || lowered.some((x) => r.left < x.right + gap && r.right > x.left - gap)) { w.hidden = true; return; }
      last = r.right;
    });
  }
  function digest() {
    const n = left().length; const decidedNow = ui.answered.size; const first = left()[0];
    const head = n
      ? `<h1 tabindex="-1">${plural(n, ['Вас ждёт', 'Вас ждут', 'Вас ждут'])} <span class="num">${n}</span> ${plural(n, ['решение', 'решения', 'решений'])}</h1>
         <p class="lead">Цель проекта: ${lower(esc(project.goal))}. Команда работает, пока вы отвечаете${first?.blocks > 1 ? `; первый ответ освободит ${first.blocks} ${plural(first.blocks, ['задачу', 'задачи', 'задач'])} спринта` : ''}.</p>
         <div class="hero-act">${btn('in-turn', `Ответить по очереди · ${n}`, { kind: 'main', ic: 'right' })}${btn('nav', 'Спросить PM', { arg: 'chat' })}</div>`
      : cur.scene === 'empty'
        ? `<h1 tabindex="-1">Проект только начат</h1><p class="lead">Спринта и задач пока нет. Напишите PM, что должно получиться, и он соберёт первый спринт.</p><div class="hero-act">${btn('nav', 'Написать PM', { arg: 'chat', kind: 'main', ic: 'right' })}${btn('nav', 'Открыть настройки', { arg: 'settings' })}</div>`
        : `${icon('check', 'mark draw')}<h1 tabindex="-1">Всё разобрано</h1>
         <p class="lead">${decidedNow ? `Команда получила ${decidedNow} ${plural(decidedNow, ['ответ', 'ответа', 'ответов'])} и продолжает работу.` : 'Команда ни о чём не спрашивает.'} Новые вопросы появятся здесь.</p>
         <div class="hero-act">${btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' })}${btn('nav', 'Написать PM', { arg: 'chat' })}</div>`;
    if (cur.scene === 'empty') return `<div class="scroll"><div class="digest" data-enter><header class="hero"><div class="hero-main">${head}</div></header></div></div>`;
    const up = n ? `<aside class="hero-side" aria-label="Первые в очереди"><h2>Первые в очереди</h2><ul class="rows compact">${left().slice(0, 3).map((q) => inboxRow(q, true)).join('')}</ul>${n > 3 ? `<p class="more"><button type="button" class="link" data-act="nav" data-arg="questions">Все ${n}${icon('right')}</button></p>` : ''}</aside>`
      : decidedNow ? `<aside class="hero-side" aria-label="Что вы решили"><h2>Что вы решили</h2><ul class="facts">${[...ui.answered].slice(-4).map(([id, text]) => `<li><span class="num">#${id}</span><span>${esc(text)}</span></li>`).join('')}</ul><p class="more"><button type="button" class="link" data-act="to-decided">Все решения${icon('right')}</button></p></aside>` : '';
    const others = ALL_PROJECTS.filter((p) => p.name !== HOME && (p.pinned || p.waiting));
    return `<div class="scroll"><div class="digest" data-enter><header class="hero"><div class="hero-main">${head}</div>${up}</header>${axis()}<div class="digest-cols">
      <section><h2>${esc(project.sprint)}</h2><p class="big num">${project.done} из ${project.total}</p>${progress()}
        ${facts([['Демо', `${esc(project.demo)}, ${esc(project.demoIn)}`], ['Проверки', `<button type="button" class="link bad" data-act="open-task" data-arg="208">${icon('fail')}${esc(project.ci)}</button>`], ['Расходы', `<span class="num">${esc(project.cost)}</span>`]])}</section>
      <section><h2>Команда сейчас</h2>${teamRows()}<p class="more"><button type="button" class="link" data-act="nav" data-arg="team">Очередь и задания${icon('right')}</button></p></section>
      <section><h2>Другие проекты</h2><ul class="facts stack">${others.map((p) => `<li><span>${esc(p.name)}</span><span>${p.waiting ? `<b class="count num">${p.waiting}</b> ${plural(p.waiting, ['ждёт', 'ждут', 'ждут'])} вас · ` : ''}${esc(lower(p.state))}</span></li>`).join('')}</ul><p class="more"><button type="button" class="link" data-act="all-projects">Все проекты${icon('right')}</button></p></section>
    </div></div></div>`;
  }

  // ---------- one question, one notice, one decision ----------
  function questionBar(q) {
    if (ui.answered.has(q.id)) { const n = left().length; return receipt(q.id, n ? `${narrow() ? 'Дальше' : 'Следующий'} · ${plural(n, ['остался', 'осталось', 'осталось'])} ${n}` : 'Готово', 'next-q'); }
    const talk = btn('talk', 'Обсудить в чате', { arg: q.id, ic: 'chat' });
    if (q.kind === 'decision') return `${talk}<span class="push"></span>${btn('answer', 'Ответить', { arg: q.id, kind: 'main', ic: 'check' })}`;
    if (q.kind === 'design') return `${talk}<span class="push"></span>${btn('view-design', 'Смотреть дизайн', { arg: q.design, kind: 'main', ic: 'right' })}`;
    if (q.kind === 'release') return `${talk}<span class="push"></span>${btn('answer', 'Не выпускать', { arg: `${q.id}:Не выпускаем` })}${btn('answer', 'Выпустить', { arg: `${q.id}:Выпускаем`, kind: 'main', ic: 'check' })}`;
    return `${talk}<span class="push"></span>${btn('answer', 'Готово, сделано', { arg: `${q.id}:Сделано`, kind: 'main', ic: 'check' })}`;
  }
  const backBtn = (label, count = '') => `<button type="button" class="back" data-act="back">${icon('left')}<span>${label}</span>${count ? `<span class="num">${count}</span>` : ''}</button>`;
  function question(q) {
    const idx = rows().findIndex((r) => r.id === q.id);
    const picked = ui.picked[q.id] ?? q.options?.find((o) => o.advised)?.id;
    const more = questionMore[q.id] ?? {};
    const fact = [q.project ? ['Проект', q.project] : null, ['Задача', `#${q.id}`], q.blocks ? ['Держит', `${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])} спринта`] : null, q.cost ? ['Цена', q.cost] : null, ['Ждёт', q.age === 'вчера' ? 'со вчера' : q.age]].filter(Boolean);
    const done = ui.answered.has(q.id);
    let middle = '';
    if (q.options) {
      middle = `<fieldset class="opts"${done ? ' disabled' : ''}><legend class="vh">Варианты ответа</legend>${q.options.map((o) => `<label class="opt"><input type="radio" name="opt-${q.id}" value="${o.id}" data-in="pick" data-arg="${q.id}"${o.id === picked ? ' checked' : ''}><span class="opt-dot" aria-hidden="true"></span>
        <span class="opt-l">${esc(o.label)}</span><span class="opt-n">${esc(o.note)}</span>${o.advised ? `<span class="opt-a">${icon('advice')}Совет команды</span>` : ''}</label>`).join('')}</fieldset>`;
    } else if (q.design) {
      middle = `<button type="button" class="q-pic" data-act="view-design" data-arg="${q.design}"><span class="shot" aria-hidden="true">${shot(q.design, 'now', narrow() ? 'phone' : 'mac')}</span><span class="q-pic-t">Стало. Сравнить с «Было» можно в просмотре дизайна${icon('right')}</span></button>`;
    } else if (more.steps) {
      middle = `<section class="q-sec"><h2>Что сделать</h2><ol class="steps">${more.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></section>`;
    }
    const tail = `${more.includes ? `<section class="q-sec"><h2>Что войдёт в выпуск</h2><ul class="dash">${more.includes.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>` : ''}${more.after ? `<section class="q-sec"><h2>Что будет после ответа</h2><p>${esc(more.after)}</p></section>` : ''}`;
    return `<div class="scroll"><article class="q${q.title.length > 90 ? ' long' : ''}" data-enter>
      ${backBtn('Ждут вас', `${idx + 1} из ${rows().length}`)}
      <header><p class="kicker">${[q.project, KIND[q.kind], ...q.tags].filter(Boolean).map(esc).join(' · ')}</p><h1 tabindex="-1">${esc(q.title)}</h1></header>
      <div class="q-cols"><div class="q-main"><p class="lead">${esc(q.body)}</p>${middle}
        ${q.advice ? `<p class="advice">${icon('advice')}<span><strong>Команда советует.</strong> ${esc(q.advice)}</span></p>` : ''}${tail}</div>
        <aside class="q-side"><dl class="q-facts">${fact.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl>
        ${more.holds ? `<section class="q-holds"><h2>Ждут этого ответа</h2><ul>${more.holds.map(([id, t]) => `<li><span class="num">#${id}</span><span>${esc(t)}</span></li>`).join('')}</ul></section>` : ''}</aside></div>
    </article></div><footer class="act" data-bar>${questionBar(q)}</footer>`;
  }
  function noticePage(x) {
    return `<div class="scroll"><article class="q" data-enter>${backBtn('К сведению')}
      <header><p class="kicker">К сведению · <span class="num">${esc(x.at)}</span></p><h1 tabindex="-1">${esc(x.title)}</h1></header>
      <div class="q-cols"><div class="q-main"><p class="lead">${esc(x.text)}</p><div class="state-act flat">${btn('follow', x.to[1], { arg: x.to[0], kind: 'main', ic: 'right' })}</div></div></div></article></div>`;
  }
  function decisionPage(d) {
    const live = ui.pending?.id === d.id; const q = d.today ? qOf(d.id) : null;
    return `<div class="scroll"><article class="q${d.title.length > 90 ? ' long' : ''}" data-enter>${backBtn('Решено')}
      <header><p class="kicker">Решено · <span class="num">${esc(d.at)}</span> · <span class="num">#${d.id}</span></p><h1 tabindex="-1">${esc(d.title)}</h1></header>
      <div class="q-cols"><div class="q-main"><p class="verdict">${icon('check')}<span><span class="verdict-k">Ваш ответ</span><strong>${esc(d.answer)}</strong></span></p>
        ${d.why ? `<p class="lead">${esc(d.why)}</p>` : q ? `<p class="lead">${esc(q.body)}</p>` : ''}
        <div class="state-act flat">${d.design ? btn('view-design', 'Смотреть дизайн', { arg: d.design, kind: 'main', ic: 'right' }) : ''}${live ? btn('undo', 'Отменить', { ic: 'undo' }) : ''}${btn('ask-dec', 'Спросить PM об этом решении', { arg: d.id, ic: 'chat' })}</div></div></div></article></div>`;
  }
  function questionsPane() {
    if (ui.view === 'info') { const x = news().find((n) => n.id === ui.nSel); return x ? noticePage(x) : `<div class="scroll">${notice('Событий пока нет', 'Здесь появится то, о чём команда сообщает, но что не требует вашего решения.')}</div>`; }
    if (ui.view === 'done') { const d = decisions().find((x) => x.id === ui.decSel); return d ? decisionPage(d) : `<div class="scroll">${notice(ui.findDec ? 'Ничего не найдено' : 'Решений пока нет', ui.findDec ? `По запросу «${ui.findDec}» решений нет. Проверьте слово или уберите запрос.` : 'Здесь будет журнал ваших ответов: что вы решили и когда.')}</div>`; }
    const q = qOf(ui.sel);
    return q ? question(q) : `<div class="scroll">${allDone()}</div>`;
  }

  // ---------- chat ----------
  function chatCard(c) {
    if (c.type === 'question') {
      const q = qOf(c.id); const done = ui.answered.get(q.id);
      return `<button type="button" class="card" data-act="open-q" data-arg="${q.id}"><span class="row-mark" aria-hidden="true">${done ? icon('check') : '<i></i>'}</span><span class="card-t"><span class="card-k">Вопрос #${q.id}${done ? ` · ${esc(done)}` : ` · ${waitsFor(q.age)}`}</span>${esc(q.title)}</span><span class="card-go">${done ? 'Открыть' : 'Ответить'}${icon('right')}</span></button>`;
    }
    const d = dOf(c.id); const done = ui.answered.get(d.issue);
    return `<div class="card shotcard"><button type="button" class="card-shot" data-act="view-design" data-arg="${d.key}" aria-label="Смотреть дизайн: ${esc(d.title)}"><span class="shot" aria-hidden="true">${shot(d.key, 'now', 'mac')}</span></button>
      <div class="card-t"><span class="card-k">Дизайн #${d.issue}${done ? ` · ${esc(done)}` : ` · ${waitsFor(d.age)}`}</span>${esc(d.title)}
      <span class="card-act">${done ? (ui.pending?.id === d.issue ? btn('undo', 'Отменить', { ic: 'undo' }) : `<span class="okline">${icon('check')}Команда берёт задачу в работу</span>`) : `${btn('approve', 'Утвердить', { arg: d.key, kind: 'main', ic: 'check' })}${btn('view-design', 'Сравнить', { arg: d.key })}`}</span></div></div>`;
  }
  const message = (m, i) => (m.from === 'you'
    ? `<div class="msg you${m.sending ? ' sending' : ''}" data-i="${i}"><p class="who">Вы · <span class="num">${m.sending ? 'Отправляем…' : esc(m.at)}</span></p><p class="say">${esc(m.text)}</p></div>`
    : `<div class="msg pm" data-i="${i}"><p class="who">PM · <span class="num">${esc(m.at)}</span>${m.took ? ` · ответил за ${esc(m.took)}` : ''}</p><div class="prose">${md(m.text, i)}</div>${m.card ? chatCard(m.card) : ''}</div>`);
  function wake() {
    const w = ui.wait;
    if (!w || w.state === 'sending') return '';
    if (w.state === 'failed') return `<div class="wake bad">${icon('fail')}<p>${esc(chatFail.text)}</p>${btn('chat-retry', chatFail.action, { ic: 'retry' })}</div>`;
    return w.state === 'working' ? `<div class="wake work">${live()}<p>${esc(w.text)} · <span class="num" data-elapsed>0 с</span></p></div>` : `<div class="wake">${icon('clock')}<p>${esc(w.text)}</p></div>`;
  }
  function thread() {
    if (cur.scene === 'empty') return `<div class="thread-in">${notice('Спросите PM о проекте', 'PM знает задачи, спринт и ваши решения. Ответ обычно приходит за минуту.')}</div>`;
    return `<div class="thread-in"><p class="day">Сегодня</p>${ui.msgs.map(message).join('')}</div>`;
  }
  const freshBtn = () => `<button type="button" class="btn fresh" data-act="to-reply">${icon('downTo')}<span>Новый ответ</span></button>`;
  function chatPane() {
    if (loadingScene()) return `<div class="scroll"><div class="thread-in">${sk(5, 'sk-chat')}</div></div>`;
    const busy = ui.wait && ui.wait.state !== 'failed';
    const quiet = cur.scene === 'empty' || !ui.wait;
    return `<h1 class="vh">Чат с PM</h1><div class="scroll thread" role="log" aria-label="Разговор с PM" tabindex="0">${thread()}</div>
      <div class="chat-foot">${ui.newReply ? freshBtn() : ''}<div class="wake-slot" role="status" aria-live="polite">${wake()}</div>
      ${quiet ? `<ul class="prompts" aria-label="Подсказки" data-scroll-x>${chatPrompts.map((p) => `<li><button type="button" data-act="prompt" data-arg="${esc(p)}">${esc(p)}</button></li>`).join('')}</ul>` : ''}
      <form class="composer" data-form="chat"><label class="vh" for="d-msg">Сообщение PM</label><textarea id="d-msg" rows="1" placeholder="Напишите PM…" data-in="draft">${esc(ui.draft)}</textarea>
      <button type="submit" class="btn main"${busy || !ui.draft.trim() ? ' disabled' : ''}>${icon('right')}<span>Отправить</span></button></form></div>`;
  }
  const railWaits = () => {
    const n = left().length;
    return `<section><h2>Ждут вашего решения</h2>${loadingScene() ? sk(2, 'sk-rows') : n ? `<ul class="rows compact">${left().slice(0, 3).map((q) => inboxRow(q, true)).join('')}</ul><p class="more"><button type="button" class="link" data-act="nav" data-arg="questions">Все вопросы: ${n}${icon('right')}</button></p>` : '<p class="none">Ничего не ждёт вашего решения.</p>'}</section>`;
  };
  const railWork = () => {
    const doing = tasks.filter((t) => t.lane === 'doing');
    return `<section><h2>В работе</h2>${loadingScene() ? sk(2, 'sk-rows') : cur.scene === 'empty' ? '<p class="none">Сейчас ничего не в работе.</p>' : `<p class="rail-line">${esc(project.sprint)} · <span class="num">${project.done} из ${project.total}</span> · демо ${esc(project.demo)}</p>
      <ul class="rows compact">${doing.map((t) => `<li><button type="button" class="row" data-act="open-task" data-arg="${t.id}"><span class="row-mark" aria-hidden="true">${live(!ui.paused)}</span><span class="row-t">${esc(t.title)}</span><span class="row-m">#${t.id} · ${esc(t.who)} · ${lower(esc(t.step))}</span></button></li>`).join('')}</ul>
      <p class="more"><button type="button" class="link" data-act="nav" data-arg="board">Открыть доску${icon('right')}</button></p>`}</section>`;
  };
  const nearEnd = (t) => t.scrollHeight - t.scrollTop - t.clientHeight < 56;
  /** A reply taller than the window starts at its first line; a short one shows the end of the conversation. */
  function placeThread(how, was) {
    const t = pane.querySelector('.thread'); if (!t) return;
    const last = t.querySelector('.msg:last-child');
    const fromTop = () => { const top = last.getBoundingClientRect().top - t.getBoundingClientRect().top; return t.scrollTop + top / scale() - 20; };
    if (how === 'keep' && was && !was.end) { t.scrollTop = was.top; return; }
    if ((how === 'arrive' || how === 'reply') && last?.classList.contains('pm') && last.offsetHeight > t.clientHeight - 48) { t.scrollTop = fromTop(); return; }
    t.scrollTop = t.scrollHeight;
  }

  // ---------- board ----------
  function taskLine(t) {
    const a = ui.answered.get(t.id);
    if (t.lane === 'blocked') return a ? `${icon('check')}<span>Вы ответили: ${esc(lower(a))}</span>` : `<span class="mine">${icon('you')}<span>${esc(t.note)}</span></span>`;
    if (t.ci === 'fail') return `<span class="bad">${icon('fail')}<span>${esc(t.note)}</span></span>`;
    if (t.lane === 'review') return `${icon('ok')}<span>${esc(t.note)} · PR #${t.pr}</span>`;
    if (t.lane === 'doing') return `${live(!ui.paused)}<span>${esc(t.who)} · ${esc(lower(t.step))} · <span class="num">${esc(t.since)}</span></span>`;
    return `<span>${esc(t.size)}</span>`;
  }
  function taskMore(t) {
    const q = qOf(t.id); const d = designs.find((x) => x.issue === t.id);
    const run = t.ci === 'fail' ? runs.find((r) => r.state === 'fail') : null;
    const fact = [['Размер', t.size], t.who ? ['Кто', t.who] : null, t.step ? ['Шаг', `${t.step}, ${t.since}`] : null, t.pr ? ['PR', `#${t.pr}`] : null].filter(Boolean);
    return `<div class="more-in"><dl class="inline">${fact.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl>
      ${run ? `<p class="bad-text">${esc(run.error)}</p>` : ''}
      <div class="more-act">${q && !ui.answered.has(q.id) && t.lane === 'blocked' ? btn('open-q', q.kind === 'action' ? 'Открыть, что нужно сделать' : 'Ответить на вопрос', { arg: q.id, kind: 'main', ic: 'right' }) : ''}${d ? btn('view-design', 'Смотреть дизайн', { arg: d.key }) : ''}${btn('ask-task', 'Спросить PM о задаче', { arg: t.id, ic: 'chat' })}</div></div>`;
  }
  function taskRow(t) {
    const open = ui.openTask === t.id;
    return `<li data-key="t${t.id}" class="${open ? 'open' : ''}"><button type="button" class="task" data-act="toggle-task" data-arg="${t.id}" aria-expanded="${open}">${icon('chev', 'tw')}<span class="num task-id">#${t.id}</span><span class="task-t">${esc(t.title)}</span><span class="task-s">${taskLine(t)}</span></button>${open ? taskMore(t) : ''}</li>`;
  }
  const nowBlock = () => `<section><h2>Сейчас</h2>${teamRows()}<p class="more"><button type="button" class="link" data-act="nav" data-arg="team">Очередь и задания${icon('right')}</button></p></section><section><h2>Ресурсы</h2>${resources()}</section>`;
  function boardPane() {
    if (loadingScene()) return `<div class="scroll"><div class="board">${sk(1, 'sk-title')}${sk(8, 'sk-rows')}</div></div>`;
    if (cur.scene === 'empty') return `<div class="scroll">${notice('Активного спринта нет', 'PM соберёт спринт, когда вы назовёте цель. Напишите ему, что должно получиться.', btn('nav', 'Написать PM', { arg: 'chat', kind: 'main', ic: 'right' }))}</div>`;
    const all = [...tasks, ...ui.added];
    const lane = ([id, label]) => {
      const items = all.filter((t) => t.lane === id); if (!items.length) return '';
      const folded = id === 'done' && !ui.doneOpen;
      const adding = id === 'next' && ui.adding ? `<form class="add" data-form="add"><label class="vh" for="d-new">Новая задача</label><input class="in" id="d-new" type="text" placeholder="Что нужно сделать?" autocomplete="off"><button type="submit" class="btn main"><span>Добавить</span></button>${btn('add-cancel', 'Отмена')}</form>` : '';
      return `<section class="lane" data-key="l${id}"><h2>${id === 'done' ? `<button type="button" class="fold" data-act="toggle-done" aria-expanded="${!folded}">${icon('chev', 'tw')}${label} <span class="num">${items.length}</span></button>` : `${label} <span class="num">${items.length}</span>`}</h2>${adding}${folded ? '' : `<ul class="tasks">${items.map(taskRow).join('')}</ul>`}</section>`;
    };
    return `<div class="scroll"><div class="board" data-enter><header class="page-h"><div><h1 tabindex="-1">${esc(project.sprint)}</h1><p class="lead"><span class="num">${project.done} из ${project.total}</span> готово · демо ${esc(project.demo)}, ${esc(project.demoIn)}</p></div>${btn('add-task', 'Новая задача', { kind: 'main', ic: 'plus' })}</header>${progress()}
      ${narrow() ? `<section class="now-mini"><h2>Сейчас</h2>${teamRows()}</section>` : ''}<div class="lanes">${LANES.map(lane).join('')}</div></div></div>`;
  }

  // ---------- designs ----------
  const devsOf = (d) => ['mac', 'phone'].filter((v) => shot(d.key, 'now', v));
  const devOf = (d) => { const have = devsOf(d); const want = ui.dev ?? (narrow() ? 'phone' : wide() ? 'both' : 'mac'); return want === 'both' ? (have.length > 1 && !narrow() ? 'both' : have[0]) : have.includes(want) ? want : have[0]; };
  const hasWas = (d) => devsOf(d).some((v) => shot(d.key, 'was', v));
  const hasMarks = (d) => Boolean(designMarks[d.key]) && d.changes.length > 0;
  const DEV = { mac: 'Mac', phone: 'iPhone' };
  function designRow(d) {
    const s = dState(d); const pic = shot(d.key, 'now', 'mac') ?? shot(d.key, 'now', 'phone');
    const tail = { waits: waitsFor(d.age), working: 'в работе', nopics: 'без экранов', approved: 'утверждено', rejected: 'на доработке', merged: `влито ${d.age} назад` }[s];
    return `<li data-key="d${d.key}"><button type="button" class="row drow" data-act="open-d" data-arg="${d.key}"${ui.dSel === d.key && (!narrow() || ui.dOpen) ? ' aria-current="true"' : ''}><span class="thumb" aria-hidden="true">${pic ?? icon('designs')}</span><span class="row-t">${esc(d.title)}</span><span class="row-m">#${d.issue} · ${tail}${d.screens.length > 1 ? ` · ${d.screens.length} экрана` : ''}</span></button></li>`;
  }
  function designGroups() {
    const find = ui.query.trim().toLowerCase();
    const match = (d) => !find || d.title.toLowerCase().includes(find) || String(d.issue).includes(find.replace('#', ''));
    const noneWait = !waiting().length;
    const html = GROUPS.map(([id, label]) => {
      const items = designs.filter((d) => groupOf(d) === id); const shown = items.filter(match);
      if (!items.length || (find && !shown.length)) return '';
      const open = find || (ui.fold[id] ?? (id === 'waits' || (noneWait && id === 'working') || items.some((d) => d.key === ui.dSel)));
      return `<section class="grp"><h3><button type="button" class="fold" data-act="fold" data-arg="${id}" aria-expanded="${Boolean(open)}">${icon('chev', 'tw')}${label} <span class="num">${items.length}</span></button></h3>${open ? `<ul class="rows">${shown.map(designRow).join('')}</ul>` : ''}</section>`;
    }).join('');
    return html || `<p class="none pad">Ничего не найдено по запросу «${esc(ui.query)}».</p>`;
  }
  function designList() {
    const head = (sub) => `<div class="list-h"><h2>Дизайн</h2>${sub ? `<p class="num">${sub}</p>` : ''}</div>`;
    if (loadingScene()) return `${head('')}${sk(6, 'sk-rows thumbs')}`;
    if (failed()) return `${head('')}<p class="none pad">Список не загрузился.</p>`;
    if (cur.scene === 'empty') return `${head('')}${narrow() ? notice('Дизайнов пока нет', 'Они появятся, когда команда приложит экраны к задаче.', btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' })) : '<p class="none pad">Дизайнов пока нет.</p>'}`;
    return `${head(waiting().length ? `${waiting().length} ждут вас` : 'Ничего не ждёт')}
      <label class="find">${icon('search')}<span class="vh">Найти дизайн</span><input type="search" placeholder="Найти дизайн" data-in="find" value="${esc(ui.query)}" autocomplete="off"><kbd aria-hidden="true">/</kbd></label>
      <div class="groups">${designGroups()}</div>`;
  }
  /** Numbered marks over «Стало»: an outline around the changed place and the number of its line in «Что изменилось». */
  function marksOf(d, dev) {
    const set = ui.marks && hasMarks(d) ? designMarks[d.key][dev] : null; if (!set) return '';
    const [W, H] = SIZE[dev];
    // On the phone a place smaller than a finger keeps its number and loses the outline.
    const k = narrow() ? (dev === 'phone' ? Math.min(app.clientWidth - 32, 680) / W : 760 / W) : 1;
    return `<div class="marks">${set.map(([x, y, w, h], i) => `<i class="mk${narrow() && Math.min(w, h) * k < 44 ? ' dot' : ''}${x >= 28 ? '' : x + w + 28 <= W ? ' mk-r' : ' mk-in'}" data-n="${i + 1}" style="left:${(x / W) * 100}%;top:${(y / H) * 100}%;width:${(w / W) * 100}%;height:${(h / H) * 100}%;--i:${i}"><b>${i + 1}</b></i>`).join('')}</div>`;
  }
  const marked = (d) => ui.marks && hasMarks(d) && devsOf(d).length > 0;
  const changesList = (d) => `<section class="dv-changes"><h2>Что изменилось</h2><ol class="changes${marked(d) ? ' linked' : ''}">${d.changes.map((c, i) => `<li${marked(d) ? ` data-n="${i + 1}" tabindex="0"` : ''}><b class="num">${i + 1}</b><span>${esc(c)}</span></li>`).join('')}</ol></section>`;
  const fig = (d, dev, when) => {
    const now = shot(d.key, 'now', dev); const was = shot(d.key, 'was', dev);
    const layers = when === 'flip' ? `<div class="ly now">${now}</div>${was ? `<div class="ly was">${was}</div>` : ''}` : `<div class="ly on">${when === 'was' ? was : now}</div>`;
    const cap = when === 'flip' ? (was ? '<span class="cap-now">Стало</span><span class="cap-was">Было</span>' : 'Стало') : when === 'was' ? 'Было' : 'Стало';
    return `<figure class="fig ${dev}"><div class="pic"${when === 'flip' && was ? ' data-hold' : ''}>${layers}${when === 'was' ? '' : marksOf(d, dev)}</div><figcaption><strong>${cap}</strong> · ${DEV[dev]}</figcaption></figure>`;
  };
  const keysHelp = (d) => `<dl class="keys">${[hasWas(d) ? ['B', 'было и стало; можно зажать картинку'] : null, hasMarks(d) ? ['D', 'показать или скрыть отличия'] : null, ['Z', 'крупно, только картинка'], ['A', 'к кнопке «Утвердить»'], ['R', 'отклонить'], ['C', 'комментарий'], ['Shift →', 'следующий дизайн'], ['/', 'найти дизайн'], ['Esc', 'закрыть']].filter(Boolean).map(([k, t]) => `<div><dt>${k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</dt><dd>${t}</dd></div>`).join('')}</dl>`;
  function stage(d) {
    const s = dState(d);
    if (!devsOf(d).length) {
      const asked = ui.asked.has(d.key);
      return `<div class="dv-none">${notice('Команда не приложила экраны', asked ? 'Вы попросили экраны. Дизайнер приложит их к задаче, и дизайн появится в «Ждут вас».' : 'Решить можно по описанию в задаче или попросить экраны.', asked ? `<span class="okline">${icon('check')}Просьба отправлена дизайнеру</span>` : `${btn('ask-screens', 'Попросить экраны', { arg: d.key, kind: 'main' })}${btn('open-task', 'Открыть задачу', { arg: d.issue })}`)}</div>`;
    }
    const dev = devOf(d); const was = hasWas(d);
    const mode = was ? ui.mode : 'now';
    const side = mode === 'side' && !narrow();
    const figs = side
      ? (dev === 'both' ? ['mac'] : [dev]).flatMap((v) => [shot(d.key, 'was', v) ? fig(d, v, 'was') : '', fig(d, v, 'now')]).join('')
      : (dev === 'both' ? ['mac', 'phone'] : [dev]).map((v) => fig(d, v, 'flip')).join('');
    const shape = side ? `side-${dev === 'both' ? 'mac' : dev}` : dev;
    const diff = hasMarks(d) ? `<button type="button" class="btn toggle" data-act="marks" aria-pressed="${ui.marks}" title="Отличия (D)">${icon('marks')}<span>Отличия</span></button>` : '';
    return `<div class="dv-tools">${was ? seg('mode', [['was', 'Было'], ['now', 'Стало'], ...(narrow() ? [] : [['side', 'Рядом']])], mode === 'side' && narrow() ? 'now' : mode, 'Сравнение') : `<p class="newscreen">${s === 'working' ? 'Новый экран в работе' : 'Новый экран'}: сравнивать не с чем</p>`}${diff}
      <span class="push"></span>${devsOf(d).length > 1 ? seg('dev', [['mac', 'Mac', 'mac'], ['phone', 'iPhone', 'phone'], ...(wide() && !side ? [['both', 'Оба']] : [])], side && dev === 'both' ? 'mac' : dev, 'Устройство') : `<p class="newscreen">Только ${DEV[dev]}</p>`}
      ${narrow() ? '' : `<button type="button" class="btn icon" data-act="keys" aria-expanded="${ui.keys}" aria-label="Клавиши" title="Клавиши (?)">${icon('help')}</button>${ui.keys ? keysHelp(d) : ''}<button type="button" class="btn icon" data-act="zoom" aria-pressed="${ui.zoom}" aria-label="${ui.zoom ? 'Вернуть список' : 'Крупно, без списка'}" title="${ui.zoom ? 'Вернуть список (Z)' : 'Крупно (Z)'}">${icon(ui.zoom ? 'close' : 'zoom')}</button>`}</div>
      <div class="dv-stage ${shape}${beside() && d.changes.length ? ' listed' : ''}" data-mode="${mode === 'was' ? 'was' : 'now'}"${narrow() && dev === 'mac' ? ' data-scroll-x' : ''}>${figs}${beside() && d.changes.length ? changesList(d) : ''}</div>`;
  }
  function designBar(d) {
    const s = dState(d); const q = questions.find((x) => x.design === d.key);
    if (ui.form) {
      const rej = ui.form.kind === 'reject';
      return `<form class="note" data-form="${ui.form.kind}"><label for="d-note">${rej ? 'Что переделать' : `Комментарий к экрану «${esc(d.screens[0] ?? d.title)}»`}</label>
        <textarea class="in" id="d-note" rows="2" data-in="note" ${rej ? 'required' : ''} placeholder="${rej ? 'Например: итог перекрывает последний товар' : 'Заметка для команды, решение остаётся за вами'}">${esc(ui.form.text)}</textarea>
        <div class="note-act">${btn('form-cancel', 'Отмена')}<button type="submit" class="btn main"${ui.form.text.trim() ? '' : ' disabled'}><span>${rej ? 'Отклонить и отправить' : 'Добавить комментарий'}</span></button></div></form>`;
    }
    if (ui.answered.has(d.issue) && (s === 'approved' || s === 'rejected')) { const n = waiting().length; return receipt(d.issue, n ? `${narrow() ? 'Дальше' : 'Следующий дизайн'} · ${plural(n, ['остался', 'осталось', 'осталось'])} ${n}` : 'Готово', 'next-d'); }
    const comment = narrow() ? `<button type="button" class="btn icon" data-act="comment" aria-label="Комментарий">${icon('pen')}</button>` : btn('comment', 'Комментарий', { ic: 'pen' });
    if (s === 'waits' && narrow()) return `${comment}${btn('reject', 'Отклонить')}${btn('approve', 'Утвердить', { arg: d.key, kind: 'main', ic: 'check', attrs: 'data-approve' })}`;
    if (s === 'waits') return `<p class="advice">${icon('advice')}<span><strong>Команда советует.</strong> ${esc(q?.advice ?? 'Утвердить.')}${q?.cost ? ` Если утвердите: ${esc(lower(q.cost))}.` : ''}</span></p><span class="push"></span>${comment}${btn('reject', 'Отклонить')}${btn('approve', 'Утвердить', { arg: d.key, kind: 'main', ic: 'check', attrs: 'data-approve' })}`;
    const line = { working: 'Команда ещё работает над этим дизайном. Решение понадобится, когда экраны будут готовы.', nopics: 'Решение понадобится, когда появятся экраны.', merged: `Влито ${d.age} назад. Решение не требуется.`, approved: 'Вы утвердили этот дизайн. Команда взяла задачу в работу.', rejected: 'Вы отклонили этот дизайн. Команда переделывает.' }[s];
    return `<p class="advice plain"><span>${esc(line)}</span></p><span class="push"></span>${comment}`;
  }
  function viewer() {
    const d = dOf(ui.dSel);
    if (!d) {
      const any = Object.keys(ui.dState).length;
      return `<div class="scroll">${notice(any ? 'Все дизайны просмотрены' : 'Ничего не ждёт вашего решения', any ? 'Команда получила ваши ответы. Остальные дизайны в списке: в работе, утверждённые и влитые.' : 'Дизайны в работе и уже влитые есть в списке.', btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' }), any ? icon('check', 'mark draw') : '')}</div>`;
    }
    const s = dState(d); const notes = [...d.comments, ...(ui.notes[d.key] ?? [])]; const advised = questions.find((x) => x.design === d.key) ?? {};
    const pos = waiting().findIndex((x) => x.key === d.key);
    const kick = [`#${d.issue}`, s === 'waits' ? waitsFor(d.age) : { working: 'в работе', nopics: 'без экранов', approved: 'утверждено', rejected: 'на доработке', merged: 'влито' }[s], d.screens.length ? `${d.screens.length > 1 ? 'экраны' : 'экран'}: ${d.screens.join(', ')}` : null].filter(Boolean);
    return `<div class="scroll dv-scroll"><article class="dv${devsOf(d).length ? '' : ' bare'}${ui.dFirst && narrow() && devsOf(d).length ? ' pic-first' : ''}" data-enter>
      ${backBtn(ui.dFirst ? 'Назад' : 'Дизайн', pos >= 0 ? `${pos + 1} из ${waiting().length}` : '')}
      <header class="dv-h"><p class="kicker">${(narrow() ? kick.slice(0, 2) : kick).map(esc).join(' · ')}</p><h1 tabindex="-1">${esc(d.title)}</h1></header>
      ${stage(d)}
      <div class="dv-info">${narrow() && s === 'waits' && !ui.answered.has(d.issue) ? `<p class="advice">${icon('advice')}<span><strong>Команда советует.</strong> ${esc(advised.advice ?? 'Утвердить.')}${advised.cost ? ` Если утвердите: ${esc(lower(advised.cost))}.` : ''}</span></p>` : ''}<section><h2>Зачем</h2><p>${esc(d.why)}</p></section>
        ${d.changes.length && (!beside() || !devsOf(d).length) ? changesList(d) : ''}
        ${notes.length ? `<section><h2>Заметки</h2><ul class="notes">${notes.map((n) => `<li><strong>${esc(n.who)}.</strong> ${esc(n.text)}</li>`).join('')}</ul></section>` : ''}</div>
    </article></div><footer class="act" data-bar>${designBar(d)}</footer>`;
  }
  /** The mark and its line in the list light each other. */
  function light(n) { pane.querySelectorAll('.mk, .changes li').forEach((el) => el.classList.toggle('hot', n != null && el.dataset.n === String(n))); }

  // ---------- «Команда» ----------
  function teamKind() {
    if (cur.scene === 'empty') return ui.started ? 'work' : 'idle';
    if (cur.scene === 'error' && cur.screen === 'team' && !ui.fixed) return 'stopped';
    return ui.paused ? 'paused' : 'work';
  }
  const teamWord = () => ({ work: 'Команда работает', paused: 'Команда на паузе', idle: 'Команда не запущена', stopped: 'Команда стоит' })[teamKind()];
  const teamDot = () => (teamKind() === 'stopped' ? icon('fail', 'bad') : live(teamKind() === 'work'));
  const queue = () => (cur.scene === 'empty' ? [] : jobsQueue.map((j, i) => ({ ...j, key: `q${i}` })).filter((j) => !ui.ranNow.has(j.key)));
  const jobs = () => (cur.scene === 'empty' ? (ui.started ? [{ what: 'Знакомство с проектом', state: 'live', at: TIME, took: 'только что', cost: '0,00 $' }] : [])
    : [...jobsQueue.filter((_, i) => ui.ranNow.has(`q${i}`)).map((j) => ({ what: j.what, state: 'live', at: TIME, took: 'только что', cost: '0,00 $' })), ...runs, ...jobsEarlier]).map((j, i) => ({ ...j, key: `r${i}` }));
  function teamHead() {
    const kind = teamKind(); const going = cur.scene === 'empty' ? 1 : team.filter((t) => t.live).length + ui.ranNow.size; const waitingJobs = queue().length;
    const count = `${plural(going, ['Идёт', 'Идут', 'Идут'])} ${going} ${plural(going, ['задание', 'задания', 'заданий'])}, ${waitingJobs ? `${waitingJobs} в очереди` : 'очередь пуста'}`;
    return {
      work: ['Команда работает', `${count}. ${project.runner}.`, btn('pause', 'Приостановить', { kind: 'main', ic: 'pause' })],
      paused: ['Команда на паузе', 'Начатые задания доделаны. Новые не начнутся, пока вы не продолжите.', btn('resume', 'Продолжить', { kind: 'main', ic: 'play' })],
      idle: ['Команда не запущена', 'Заданий пока не было. Запустите команду, и PM начнёт с вопроса о цели проекта.', btn('start', 'Запустить команду', { kind: 'main', ic: 'play' })],
      stopped: ['Команда стоит: раннер не на связи', `Mac mini не отвечает с 14:20. ${waitingJobs} ${plural(waitingJobs, ['задание ждёт', 'задания ждут', 'заданий ждут'])} в очереди и ${plural(waitingJobs, ['начнётся само', 'начнутся сами', 'начнутся сами'])}, когда он вернётся. Проверьте, что компьютер включён и в сети.`, `${btn('fix', 'Проверить связь', { kind: 'main', ic: 'retry' })}`],
    }[kind];
  }
  function nowRows() {
    const kind = teamKind(); const n = left().length;
    const roles = cur.scene === 'empty' ? (ui.started ? [{ ...teamRoles[0], now: 'Читает проект', since: 'только что' }] : []) : teamRoles.slice(0, 4);
    const line = (r) => (kind === 'stopped' ? 'Ждёт раннер' : kind === 'paused' && r.state === 'live' ? `На паузе: ${lower(r.now)}` : r.now);
    const mine = n ? `<li><button type="button" class="nrow mine" data-act="nav" data-arg="questions"><span class="nrow-m"><i class="dot"></i></span><span class="nrow-r">Вы</span><span class="nrow-d">${plural(n, ['Ждёт', 'Ждут', 'Ждут'])} вас: <b class="count num">${n}</b></span><span class="nrow-s">Открыть${icon('right')}</span></button></li>` : '';
    if (!roles.length && !mine) return '<p class="none">Никто не работает.</p>';
    return `<ul class="nowl">${roles.map((r) => `<li><button type="button" class="nrow" data-act="role" data-arg="${r.key}" aria-pressed="${ui.role === r.key}"><span class="nrow-m">${live(r.state === 'live' && kind === 'work')}</span><span class="nrow-r">${esc(r.role)}</span><span class="nrow-d">${esc(line(r))}</span><span class="nrow-s num">${esc(r.since)}</span></button></li>`).join('')}${mine}</ul>`;
  }
  function jobRows() {
    const kind = teamKind(); const word = { live: kind === 'stopped' ? 'прервано' : 'идёт', done: 'готово', fail: 'не прошло' }; const mark = { live: live(kind === 'work'), done: icon('check'), fail: icon('fail') };
    const dl = (pairs) => `<dl class="inline">${pairs.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl>`;
    const row = (j, queued) => {
      const open = ui.openJob === j.key; const help = jobHelp[j.what];
      const more = queued
        ? `<p>${esc(kind === 'paused' ? 'Начнётся, когда вы продолжите работу.' : kind === 'stopped' ? 'Начнётся, когда раннер вернётся на связь.' : j.why)}</p>${kind === 'work' ? `<div class="more-act">${btn('run-now', 'Запустить сейчас', { arg: j.key, ic: 'play' })}</div>` : ''}`
        : `${dl([['Начато', j.at], [j.state !== 'live' ? 'Заняло' : kind === 'stopped' ? 'Шло' : 'Идёт', j.took], ['Стоило', j.cost]])}${j.error ? `<p class="bad-text">${esc(j.error)}</p>` : ''}${help ? `<p>${esc(help.did)} ${esc(help.you)}</p>` : ''}${j.state === 'fail' ? `<div class="more-act">${btn('ask-job', 'Спросить PM', { arg: j.what, ic: 'chat' })}</div>` : ''}`;
      return `<li data-key="${j.key}" class="${open ? 'open' : ''}"><button type="button" class="run${j.state === 'fail' ? ' failed' : ''}" data-act="toggle-job" data-arg="${j.key}" aria-expanded="${open}">${icon('chev', 'tw')}<span class="run-w">${esc(j.what)}</span><span class="run-s">${queued ? `${icon('clock')}в очереди` : `${mark[j.state]}${word[j.state]}`}</span><span class="num run-at">${esc(queued ? j.eta : j.at)}</span></button>${open ? `<div class="more-in">${more}</div>` : ''}</li>`;
    };
    const q = queue(); const all = jobs();
    if (!q.length && !all.length) return '<p class="none">Заданий пока не было.</p>';
    return `${q.length ? `<h3 class="sub">В очереди <span class="num">${q.length}</span></h3><ul class="runs">${q.map((j) => row(j, true)).join('')}</ul>` : ''}${all.length ? `<h3 class="sub">Сегодня <span class="num">${all.length}</span></h3><ul class="runs">${all.map((j) => row(j, false)).join('')}</ul>` : ''}`;
  }
  /** The pipeline, left to right: a quiet row of roles with thin arrows. A node opens the role's details in the rail. */
  function flow() {
    const kind = teamKind();
    const mark = (r) => (r.state === 'fail' ? icon('fail', 'bad') : r.state === 'mine' ? '<i class="dot"></i>' : live(r.state === 'live' && kind === 'work'));
    return `<div class="flow"><ol class="flow-row" aria-label="Как задача идёт по команде, слева направо">${teamRoles.map((r) => `<li><button type="button" class="node" data-act="role" data-arg="${r.key}" aria-pressed="${ui.role === r.key}"><span class="node-r">${esc(r.role)}</span><span class="node-s${r.state === 'fail' ? ' bad' : r.state === 'mine' ? ' mine' : ''}">${mark(r)}<span>${esc(kind === 'stopped' && (r.state === 'live' || r.state === 'idle') ? 'Ждёт раннер' : r.now)}</span></span></button></li>`).join('')}</ol>
      <div class="flow-back" aria-hidden="true"><i></i><span>на доработку</span></div>
      <p class="flow-cap">Задача идёт слева направо. Ревью и проверки возвращают её разработчику, если что-то не так. Нажмите на роль, чтобы увидеть её модель и лимиты.</p></div>`;
  }
  function roleDetails(key) {
    const r = teamRoles.find((x) => x.key === key); if (!r) return '';
    return `<section class="role" data-enter-rail><header class="role-h"><h2 tabindex="-1">${esc(r.role)}</h2><button type="button" class="btn icon" data-act="role-close" aria-label="Закрыть: ${esc(r.role)}">${icon('close')}</button></header>
      <p class="role-does">${esc(r.does)}</p>
      ${facts([['Сейчас', `${esc(r.now)}, ${esc(r.since)}`], ['Модель', esc(r.model ?? 'не нужна')], ['Лимит', esc(r.limit)], ['Сегодня', `<span class="num">${esc(r.today)}</span>`]])}
      <p class="more"><button type="button" class="link" data-act="to-settings" data-arg="team">${r.model ? 'Изменить модель и лимиты' : 'Настройки команды'}${icon('right')}</button></p></section>`;
  }
  const teamRail = () => `<div class="rail">${loadingScene() ? sk(4, 'sk-rows') : `${ui.role ? roleDetails(ui.role) : ''}<section><h2>Ресурсы</h2>${resources()}</section>${ui.role || cur.scene === 'empty' ? '' : '<p class="none">Нажмите на роль, чтобы увидеть её модель и лимиты.</p>'}`}</div>`;
  function teamPane() {
    if (loadingScene()) return `<div class="scroll"><div class="teamp">${sk(1, 'sk-title')}${sk(6, 'sk-rows')}</div></div>`;
    const [title, text, action] = teamHead(); const view = roomy() ? ui.teamView : 'list';
    return `<div class="scroll"><div class="teamp" data-enter><header class="page-h"><div><p class="kicker">Команда</p><h1 tabindex="-1">${teamKind() === 'stopped' ? icon('fail', 'h-ic bad') : ''}${esc(title)}</h1><p class="lead">${esc(text)}</p></div>${action}</header>
      ${roomy() && cur.scene !== 'empty' ? `<div class="page-tools">${seg('team-view', [['list', 'Список'], ['flow', 'Схема']], view, 'Вид')}</div>` : ''}
      ${view === 'flow' && cur.scene !== 'empty' ? flow() : `<div class="team-cols"><section><h2>Сейчас</h2>${nowRows()}</section><section><h2>Очередь и последние задания</h2>${jobRows()}</section></div>`}
      ${narrow() ? `<section class="now-tail"><h2>Ресурсы</h2>${resources()}</section>` : ''}</div></div>`;
  }

  // ---------- «Аналитика» ----------
  const SPAN = { week: 'неделю', month: '30 дней', sprint: 'четыре дня спринта' };
  const CHARTS = ['spend', 'done', 'merge', 'first'];
  const niceTop = (v) => [2, 4, 6, 8, 10, 12, 16, 20, 30, 40, 60, 80, 100].find((n) => n >= v) ?? Math.ceil(v / 50) * 50;
  const dec = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1).replace('.', ','));
  function chartData(kind) {
    const p = analytics[ui.period];
    const xs = kind === 'spend' ? p.spendX ?? p.x : p.x;
    const perDay = kind === 'spend' || p.by === 'по дням';
    const sub = { spend: 'Расходы по дням, $', done: `Готовые задачи ${p.by}`, merge: `Время от задачи до слияния, часы. Медиана ${p.by}`, first: `Принятые PR ${p.by}` }[kind];
    const cols = { spend: ['Расходы, $'], done: ['Готово задач'], merge: ['Часов до слияния'], first: ['С первого раза', 'После доработки'] }[kind];
    const vals = kind === 'first' ? p.first.map((v, i) => [v, p.rework[i]]) : p[kind].map((v) => [v]);
    return { p, xs, sub, cols, vals, title: p[`${kind}Title`], head: perDay ? 'День' : 'Неделя с' };
  }
  /** A chart is drawn at the width it gets, so its text keeps the size of the interface. One axis, gridlines only inside the plot. */
  function chartSvg(kind, W) {
    const { xs, vals, title } = chartData(kind);
    const H = 212; const m = { l: 34, r: kind === 'first' ? 134 : kind === 'spend' ? 84 : 10, t: 24, b: 28 };
    const totals = vals.map((v) => sum(v));
    const top = niceTop(Math.max(...totals, kind === 'spend' ? analytics.budgetDay : 0));
    const pw = W - m.l - m.r; const ph = H - m.t - m.b; const step = pw / xs.length;
    const X = (i) => m.l + step * (i + 0.5); const Y = (v) => m.t + ph - (v / top) * ph;
    const txt = (x, y, s, cls = 'c-t', anchor = 'middle') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="${cls}" text-anchor="${anchor}">${esc(s)}</text>`;
    const grid = [0, top / 2, top].map((v) => `<path class="c-g${v ? '' : ' base'}" d="M${m.l} ${Y(v)}H${m.l + pw}"/>${txt(m.l - 8, Y(v) + 5, dec(v), 'c-t', 'end')}`).join('');
    const every = Math.ceil((Math.max(...xs.map((x) => x.length)) * 8.5 + 14) / step);
    const xl = xs.map((x, i) => ((xs.length - 1 - i) % every ? '' : txt(X(i), H - 8, x))).join('');
    const bw = Math.min(32, step * 0.62); const peak = totals.indexOf(Math.max(...totals));
    const labelled = (i) => step >= 44 || i === peak || i === xs.length - 1;
    // A value that would sit on the budget line moves just above it.
    const line = kind === 'spend' ? Y(analytics.budgetDay) : -99; const lift = (y) => (y > line - 5 && y < line + 17 ? line - 7 : y);
    let marks = '';
    if (kind === 'merge') {
      marks = `<path class="c-line" d="${totals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}"/>${totals.map((v, i) => `<circle class="c-dot" cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3.5"/>${step >= 56 || i === 0 || i === xs.length - 1 ? txt(X(i), Y(v) - 10, `${dec(v)} ч`, 'c-v') : ''}`).join('')}`;
    } else if (kind === 'first') {
      const last = vals.length - 1; const y1 = Y(vals[last][0] / 2) + 5; const y2 = Math.min(Y(vals[last][0] + vals[last][1] / 2) + 5, y1 - 20);
      marks = `${vals.map(([a, b], i) => `${a ? `<rect class="c-bar" x="${(X(i) - bw / 2).toFixed(1)}" y="${Y(a).toFixed(1)}" width="${bw.toFixed(1)}" height="${(Y(0) - Y(a)).toFixed(1)}"/>` : ''}${b ? `<rect class="c-bar two" x="${(X(i) - bw / 2).toFixed(1)}" y="${Y(a + b).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Y(a) - Y(a + b) - 2).toFixed(1)}"/>` : ''}`).join('')}${txt(m.l + pw + 10, y1, 'с первого раза', 'c-v', 'start')}${txt(m.l + pw + 10, y2, 'после доработки', 'c-t', 'start')}`;
    } else {
      marks = totals.map((v, i) => `${v ? `<rect class="c-bar" x="${(X(i) - bw / 2).toFixed(1)}" y="${Y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(Y(0) - Y(v)).toFixed(1)}"/>` : ''}${v && labelled(i) ? txt(X(i), lift(Y(v) - 6), dec(v), 'c-v') : ''}`).join('');
      if (kind === 'spend') marks += `<path class="c-budget" d="M${m.l} ${line}H${m.l + pw}"/>${txt(m.l + pw + 8, line - 1, 'бюджет', 'c-t', 'start')}${txt(m.l + pw + 8, line + 17, `${analytics.budgetDay} $ в день`, 'c-t', 'start')}`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(title)}">${grid}${marks}${xl}</svg>`;
  }
  function chartTable(kind) {
    const { xs, cols, vals, head, p } = chartData(kind);
    const rowsOf = xs.map((x, i) => `<tr><th scope="row">${esc(x)}</th>${vals[i].map((v) => `<td class="num">${kind === 'spend' ? v.toFixed(2).replace('.', ',') : dec(v)}</td>`).join('')}</tr>`);
    const parts = rowsOf.length > 12 ? [rowsOf.slice(0, 10), rowsOf.slice(10, 20), rowsOf.slice(20)] : [rowsOf];
    return `<div class="tbls">${parts.map((part, n) => `<table><caption class="vh">${esc(p[`${kind}Title`])}, ${esc(p.range)}${parts.length > 1 ? `, часть ${n + 1}` : ''}</caption><thead><tr><th scope="col">${head}</th>${cols.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${part.join('')}</tbody></table>`).join('')}</div>`;
  }
  function drawCharts() {
    pane.querySelectorAll('[data-plot]').forEach((el) => { const w = Math.floor(el.clientWidth); if (w > 0 && el.dataset.w !== String(w)) { el.dataset.w = w; el.innerHTML = chartSvg(el.dataset.plot, w); } });
  }
  function analyticsPane() {
    const head = (title, lead) => `<header class="page-h"><div><p class="kicker">Аналитика${title ? ` · ${esc(analytics[ui.period].range)}` : ''}</p>${title ? `<h1 tabindex="-1">${esc(title)}</h1><p class="lead">${lead}</p>` : sk(1, 'sk-title')}</div>${seg('period', PERIODS, ui.period, 'Период')}</header>`;
    if (loadingScene()) return `<div class="scroll"><div class="an">${head('', '')}<div class="charts">${sk(4, 'sk-chart')}</div></div></div>`;
    if (cur.scene === 'empty') return `<div class="scroll"><div class="an">${notice('Данных пока нет', 'Аналитика появится после первого задания команды: расходы, готовые задачи и время от задачи до слияния.', btn('nav', 'Открыть «Команду»', { arg: 'team', kind: 'main', ic: 'right' }))}</div></div>`;
    const p = analytics[ui.period]; const spent = sum(p.spend); const budget = analytics.budgetDay * p.spend.length; const doneN = sum(p.done); const maxRole = Math.max(...p.roles.map((r) => r[1]));
    const lead = `За ${SPAN[ui.period]} команда потратила <span class="num">${money(spent)}</span> из <span class="num">${money(budget)}</span> бюджета и закрыла <span class="num">${doneN}</span> ${plural(doneN, ['задачу', 'задачи', 'задач'])}. Дороже всего работа разработчика: <span class="num">${Math.round((maxRole / spent) * 100)} %</span> расходов.`;
    const chart = (kind) => { const c = chartData(kind); const open = Boolean(ui.table[kind]);
      return `<figure class="chart"><figcaption><h2>${esc(c.title)}</h2><p>${esc(c.sub)}</p></figcaption><div class="plot" data-plot="${kind}"></div>
        <button type="button" class="fold" data-act="table" data-arg="${kind}" aria-expanded="${open}">${icon('chev', 'tw')}Таблица</button>${open ? chartTable(kind) : ''}</figure>`; };
    return `<div class="scroll"><div class="an" data-enter>${head(p.head, lead)}<div class="charts">${CHARTS.map(chart).join('')}</div>
      <div class="an-cols"><section><h2>Расходы по ролям</h2><ul class="bars">${p.roles.map(([r, v]) => `<li><span class="bars-n">${esc(r)}</span><span class="bars-b" aria-hidden="true"><i style="--p:${v / maxRole}"></i></span><span class="num bars-v">${money(v)}</span><span class="num bars-p">${Math.round((v / spent) * 100)} %</span></li>`).join('')}</ul></section>
      <section><h2>Самые дорогие задачи</h2><ol class="tops">${p.top.map(([id, t, v]) => `<li><button type="button" class="top-row" data-act="open-task" data-arg="${id}"><span class="num task-id">#${id}</span><span class="top-t">${esc(t)}</span><span class="num top-v">${money(v)}</span></button></li>`).join('')}</ol></section></div></div></div>`;
  }

  // ---------- «Настройки проекта» ----------
  const SEC_OF = { repos: 'Подключение', stage: 'Подключение', roles: 'Команда', parallel: 'Команда', workFrom: 'Команда', workTo: 'Команда', budget: 'Бюджет', warn: 'Бюджет', onEnd: 'Бюджет', push: 'Уведомления', mail: 'Уведомления', email: 'Уведомления', what: 'Уведомления', quietFrom: 'Уведомления', quietTo: 'Уведомления' };
  const getPath = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
  const setPath = (o, path, v) => { const keys = path.split('.'); const last = keys.pop(); keys.reduce((x, k) => x[k], o)[last] = v; };
  const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  const changed = () => [...new Set(Object.keys(ui.set).filter((k) => JSON.stringify(ui.set[k]) !== JSON.stringify(ui.saved[k])).map((k) => SEC_OF[k]))];
  function fieldError(path) {
    const v = getPath(ui.set, path);
    if (path === 'stage') return /^https:\/\/[^\s./]+\.[^\s]+$/.test(v) ? '' : 'Адрес должен начинаться с https://, например https://stage.demo-shop.example.com';
    if (path === 'budget') return typeof v !== 'number' ? 'Введите сумму числом, например 150.' : v < settingsData.spent ? `В ${settingsData.month} уже потрачено ${money(settingsData.spent)}. Бюджет не может быть меньше.` : '';
    if (path === 'parallel') return whole(v, 1, 4) ? '' : 'От 1 до 4 заданий: больше раннер не выдержит.';
    if (path.endsWith('.steps')) return whole(v, 10, 200) ? '' : 'От 10 до 200 шагов.';
    if (path === 'email') return !ui.set.mail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Адрес выглядит неполным. Пример: owner@example.com';
    return '';
  }
  const checkedPaths = () => ['stage', 'budget', 'parallel', 'email', ...ui.set.roles.map((_, i) => `roles.${i}.steps`)];
  const invalid = () => checkedPaths().filter(fieldError);
  const fid = (path) => `d-f-${path.replace(/[^\w]/g, '-')}`;
  const described = (path, hint) => `aria-describedby="${hint ? `${fid(path)}-h ` : ''}${fid(path)}-e"${fieldError(path) ? ' aria-invalid="true"' : ''}`;
  /** One field of the kit: label, control, hint, error. The error line is always there, so it can appear without a repaint. */
  function field(path, label, control, hint = '') {
    const err = fieldError(path);
    return `<div class="f${err ? ' bad' : ''}" data-f="${path}"><label for="${fid(path)}">${label}</label>${control}${hint ? `<p class="f-hint" id="${fid(path)}-h">${hint}</p>` : ''}<p class="f-err" id="${fid(path)}-e"${err ? '' : ' hidden'}>${icon('fail')}<span>${esc(err)}</span></p></div>`;
  }
  const textIn = (path, type, hint, more = '') => `<input class="in" id="${fid(path)}" type="${type}" data-set="${path}" value="${esc(getPath(ui.set, path))}" ${described(path, hint)} ${more}>`;
  const numIn = (path, by, hint) => `<span class="numf"><button type="button" data-act="step" data-arg="${path}:${-by}" aria-label="Меньше на ${by}" tabindex="-1">${icon('minus')}</button><input class="in" id="${fid(path)}" type="text" inputmode="numeric" autocomplete="off" data-set="${path}" data-num value="${esc(getPath(ui.set, path))}" ${described(path, hint)}><button type="button" data-act="step" data-arg="${path}:${by}" aria-label="Больше на ${by}" tabindex="-1">${icon('plus')}</button></span>`;
  const selectIn = (path, options, hint) => `<span class="sel"><select class="in" id="${fid(path)}" data-set="${path}" ${described(path, hint)}>${options.map(([v, t]) => `<option value="${v}"${String(getPath(ui.set, path)) === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>${icon('down')}</span>`;
  const switchIn = (path, label, hint = '') => `<label class="sw"><input type="checkbox" role="switch" data-set="${path}"${getPath(ui.set, path) ? ' checked' : ''}><span class="sw-t" aria-hidden="true"></span><span class="sw-l">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></label>`;
  const radios = (path, legend, options) => `<fieldset class="f radios"><legend>${legend}</legend>${options.map(([v, label, note]) => `<label class="opt"><input type="radio" name="${fid(path)}" value="${v}" data-set="${path}"${getPath(ui.set, path) === v ? ' checked' : ''}><span class="opt-dot" aria-hidden="true"></span><span class="opt-l">${esc(label)}</span><span class="opt-n">${esc(note)}</span></label>`).join('')}</fieldset>`;

  const setupSteps = () => settingsData.setup.map((s, i) => ({ ...s, n: i + 1, open: cur.scene === 'empty' || (Boolean(s.missing) && !ui.answered.has(s.q)) }));
  const repoRows = () => { const f = ui.repoFind.trim().toLowerCase(); const found = settingsData.repos.filter((r) => r.includes(f)); return found.length ? found.map((r) => `<li>${switchIn(`repos.${r}`, r)}</li>`).join('') : `<li class="none">Репозитория «${esc(ui.repoFind)}» в example-org нет.</li>`; };
  function setupSec() {
    const steps = setupSteps(); const todo = steps.filter((s) => s.open); const total = steps.length; const [next, ...rest] = todo;
    const go = (s, kind) => (s.q && cur.scene !== 'empty' ? btn('open-q', kind === 'main' ? 'Открыть, что нужно сделать' : 'Открыть', { arg: s.q, kind, ic: kind === 'main' ? 'right' : '' }) : btn('dialog', kind === 'main' ? s.title : 'Открыть', { arg: 'connect', kind, ic: kind === 'main' ? 'right' : '' }));
    return `<header class="set-h"><h1 tabindex="-1">Подключение</h1><p class="lead">${todo.length ? `${plural(todo.length, ['Остался', 'Осталось', 'Осталось'])} ${todo.length} ${plural(todo.length, ['шаг', 'шага', 'шагов'])} из ${total}. ${cur.scene === 'empty' ? 'Начните с GitHub: без него команде негде работать.' : 'Без них команда не сможет открыть оплату.'}` : 'Всё подключено, команда может работать.'}</p></header>
      ${next ? `<section class="setup-next"><p class="kicker">Шаг ${next.n} из ${total}${next.q ? ' · нужны вы' : ''}</p><h2>${esc(next.title)}</h2>${next.note && next.q && cur.scene !== 'empty' ? `<p>${esc(next.note)}</p>` : ''}<div class="state-act flat">${go(next, 'main')}</div></section>` : ''}
      <ul class="setup">${rest.map((s) => `<li><span class="setup-m"><i class="ring"></i></span><span class="setup-t"><strong>${esc(s.title)}</strong>${s.q && cur.scene !== 'empty' ? `<span>${esc(s.note)}</span>` : ''}</span>${go(s, 'quiet')}</li>`).join('')}${steps.filter((s) => !s.open).map((s) => `<li class="ok"><span class="setup-m">${icon('check')}</span><span class="setup-t"><strong>${esc(s.done ?? `${s.title}: готово`)}</strong><span>${esc(s.missing ? 'Вы ответили сегодня' : s.note)}</span></span></li>`).join('')}</ul>
      ${cur.scene === 'empty' ? '' : `<section class="set-sec"><h2>Репозитории</h2><p class="sec-lead">Команда открывает PR только в отмеченных репозиториях.</p>
        <label class="find">${icon('search')}<span class="vh">Найти репозиторий</span><input type="search" placeholder="Найти репозиторий" data-in="repo-find" value="${esc(ui.repoFind)}" autocomplete="off"></label><ul class="switches" data-repos>${repoRows()}</ul></section>
      <section class="set-sec"><h2>Стейдж</h2>${field('stage', 'Адрес стейджа', textIn('stage', 'url', true, 'inputmode="url" autocomplete="off" spellcheck="false"'), 'Сюда команда выкладывает каждую влитую задачу. Этот же адрес вы показываете на демо.')}</section>`}`;
  }
  function teamSec() {
    const models = settingsData.models.map(([v, t]) => [v, t]);
    return `<header class="set-h"><h1 tabindex="-1">Команда</h1><p class="lead">Кто работает над проектом, на какой модели и с какими лимитами.</p></header>
      <section class="set-sec"><h2>Роли</h2><ul class="roles">${ui.set.roles.map((r, i) => `<li>${switchIn(`roles.${i}.on`, r.role, teamRoles.find((x) => x.key === r.key)?.does)}${field(`roles.${i}.model`, 'Модель', selectIn(`roles.${i}.model`, models))}${field(`roles.${i}.steps`, 'Шагов на задание', numIn(`roles.${i}.steps`, 10))}</li>`).join('')}</ul>
        <p class="sec-note">${settingsData.models.map(([, t, note]) => `${t}: ${note}`).join('. ')}.</p></section>
      <section class="set-sec"><h2>Лимиты</h2>${field('parallel', 'Заданий одновременно', numIn('parallel', 1, true), 'Чем больше заданий идёт сразу, тем быстрее тратится лимит.')}
        <div class="f-row">${field('workFrom', 'Работать с', textIn('workFrom', 'time'))}${field('workTo', 'До', textIn('workTo', 'time'))}</div><p class="f-hint">В остальное время команда не начинает новые задания.</p></section>`;
  }
  function budgetSec() {
    const cap = typeof ui.saved.budget === 'number' ? ui.saved.budget : 0;
    return `<header class="set-h"><h1 tabindex="-1">Бюджет</h1><p class="lead">В ${settingsData.month} потрачено <span class="num">${money(settingsData.spent)}</span> из <span class="num">${money(cap)}</span>.</p><div class="prog" role="img" aria-label="Потрачено ${Math.round((settingsData.spent / cap) * 100)} % бюджета"><i style="--p:${Math.min(1, settingsData.spent / cap)}"></i></div></header>
      <section class="set-sec">${field('budget', 'Бюджет на месяц, $', numIn('budget', 10, true), 'Счёт идёт с первого числа месяца.')}
        ${field('warn', 'Предупредить меня', selectIn('warn', [['50', 'Когда потрачена половина'], ['80', 'Когда потрачено 80 %'], ['90', 'Когда потрачено 90 %']], true), 'Предупреждение придёт в «Ждут вас», работа не остановится.')}
        ${radios('onEnd', 'Когда бюджет закончится', settingsData.onEnd)}</section>`;
  }
  function notifySec() {
    return `<header class="set-h"><h1 tabindex="-1">Уведомления</h1><p class="lead">Как консоль сообщает вам о проекте ${esc(HOME)}.</p></header>
      <section class="set-sec"><ul class="switches"><li>${switchIn('push', 'Пуш на этом устройстве', 'Приходит сразу, когда команде нужен ваш ответ')}</li><li>${switchIn('mail', 'Письма на почту', 'Сводка раз в день, утром')}</li></ul>
        ${field('email', 'Почта для писем', textIn('email', 'email', true, 'autocomplete="email" spellcheck="false"'), 'Нужна, только если письма включены.')}
        ${field('what', 'О чём сообщать', selectIn('what', [['mine', 'Только о том, что ждёт меня'], ['all', 'Обо всём, включая «К сведению»']]))}</section>
      <section class="set-sec"><h2>Тихие часы</h2><div class="f-row">${field('quietFrom', 'Не беспокоить с', textIn('quietFrom', 'time'))}${field('quietTo', 'До', textIn('quietTo', 'time'))}</div><p class="f-hint">В это время уведомления копятся и приходят одной сводкой.</p></section>`;
  }
  function archiveSec() {
    if (ui.archived) return `<header class="set-h"><h1 tabindex="-1">Проект в архиве</h1><p class="lead">Команда остановлена ${NOW.replace(', ', ' в ')}. Задачи, дизайны и решения на месте.</p><div class="state-act flat">${btn('unarchive', 'Вернуть из архива', { kind: 'main', ic: 'undo' })}</div></header>`;
    return `<header class="set-h"><h1 tabindex="-1">Архив</h1><p class="lead">Архив убирает проект из списка и останавливает команду. Ничего не удаляется.</p></header>
      <section class="set-sec danger"><h2>Архивировать проект</h2><ul class="dash"><li>Команда остановится, задания из очереди отменятся.</li><li>Задачи, дизайны и решения останутся.</li><li>Вернуть проект можно в любой момент, в списке «Все проекты».</li></ul>
        <div class="state-act flat">${btn('dialog', 'Архивировать проект…', { arg: 'archive', kind: 'danger' })}</div></section>`;
  }
  function settingsList() {
    const head = '<div class="list-h"><h2>Настройки проекта</h2></div>';
    if (loadingScene()) return `${head}${sk(5, 'sk-rows')}`;
    if (failed()) return `${head}<p class="none pad">Настройки не загрузились.</p>`;
    const todo = setupSteps().filter((s) => s.open).length; const s = ui.saved; const on = s.roles.filter((r) => r.on).length;
    const line = { setup: todo ? `<b class="count num">${todo}</b> ${plural(todo, ['шаг остался', 'шага осталось', 'шагов осталось'])}` : 'Всё подключено', team: `${on} ${plural(on, ['роль', 'роли', 'ролей'])} · до ${esc(s.parallel)} ${plural(Number(s.parallel), ['задания', 'заданий', 'заданий'])} сразу`, budget: `${money(Number(s.budget))} в месяц`, notify: [s.push ? 'пуш' : null, s.mail ? 'почта' : null].filter(Boolean).join(' и ') || 'выключены', archive: ui.archived ? 'Проект в архиве' : 'Проект активен' };
    return `${head}<ul class="rows secs" aria-label="Разделы настроек">${SECTIONS.map(([id, label, ic]) => `<li><button type="button" class="row" data-act="sec" data-arg="${id}"${ui.sec === id && (!narrow() || ui.sOpen) ? ' aria-current="true"' : ''}><span class="row-mark" aria-hidden="true">${icon(ic)}</span><span class="row-t">${label}</span><span class="row-m">${line[id].charAt(0).toUpperCase() + line[id].slice(1)}</span></button></li>`).join('')}</ul>`;
  }
  function saveBar() {
    if (ui.justSaved) return `<div class="receipt">${icon('check', 'draw')}<p class="receipt-t"><strong>Настройки сохранены</strong><span>Команда учтёт их со следующего задания.</span></p></div>`;
    const where = changed(); const bad = invalid().length;
    if (!where.length) return '';
    return `<p class="advice plain"><span><strong>Есть несохранённые изменения.</strong> ${bad ? `Исправьте ${bad} ${plural(bad, ['поле', 'поля', 'полей'])}, чтобы сохранить.` : `${where.join(', ')}.`}</span></p><span class="push"></span>${btn('discard', narrow() ? 'Отменить' : 'Отменить изменения')}${btn('save', 'Сохранить', { kind: 'main', ic: 'check', attrs: bad ? 'disabled' : '' })}`;
  }
  /** After a change only what depends on it is updated, so the field under the hand is never replaced. */
  function syncSettings() {
    pane.querySelectorAll('[data-f]').forEach((f) => {
      const err = fieldError(f.dataset.f); const line = f.querySelector('.f-err');
      f.classList.toggle('bad', Boolean(err)); line.hidden = !err; if (err) line.lastElementChild.textContent = err;
      const input = f.querySelector('.in'); if (err) input?.setAttribute('aria-invalid', 'true'); else input?.removeAttribute('aria-invalid');
    });
    const bar = pane.querySelector('[data-bar]'); const was = bar.hidden; const html = saveBar();
    bar.hidden = !html; bar.innerHTML = html;
    if (was && html) anim(bar, RISE, 240);
  }
  function settingsPane() {
    if (loadingScene()) return `<div class="scroll"><div class="setf">${sk(1, 'sk-title')}${sk(4, 'sk-fields')}</div></div>`;
    const sec = { setup: setupSec, team: teamSec, budget: budgetSec, notify: notifySec, archive: archiveSec }[ui.sec]();
    const bar = saveBar();
    return `<div class="scroll"><form class="setf" data-form="settings" data-enter novalidate>${backBtn('Настройки проекта')}${sec}</form></div><footer class="act" data-bar${bar ? '' : ' hidden'}>${bar}</footer>`;
  }

  // ---------- painting ----------
  function projectsPage() {
    const mine = ALL_PROJECTS.filter((p) => (p.name === HOME ? left().length : p.waiting)).length;
    return `<div class="scroll"><div class="digest" data-enter><header class="page-h"><div><h1 tabindex="-1">Все проекты</h1><p class="lead">${ALL_PROJECTS.length} проектов, вас ждут в ${mine}. Демо-данные есть только у ${esc(HOME)}.</p></div>${btn('dialog', 'Добавить проект', { arg: 'add-project', ic: 'plus' })}</header>
      <ul class="rows plist">${ALL_PROJECTS.map((p) => { const n = p.name === HOME ? left().length : p.waiting; return `<li><button type="button" class="row" data-act="pick-proj" data-arg="${esc(p.name)}"><span class="row-mark" aria-hidden="true">${n ? '<i></i>' : ''}</span><span class="row-t">${esc(p.name)}${p.pinned ? icon('pin') : ''}</span><span class="row-m">${n ? `${n} ${plural(n, ['ждёт', 'ждут', 'ждут'])} вас · ` : ''}${esc(p.state)} · ${esc(lower(p.line))}</span></button></li>`; }).join('')}</ul></div></div>`;
  }
  function listHtml() {
    if (elsewhere()) return '';
    if (cur.screen === 'chat') return `<div class="rail">${railWaits()}<div class="rail-work">${railWork()}</div></div>`;
    if (cur.screen === 'board') return loadingScene() ? `<div class="rail">${sk(4, 'sk-rows')}</div>` : failed() ? '<div class="rail"><p class="none">Команда не загрузилась.</p></div>' : cur.scene === 'empty' ? `<div class="rail now"><section><h2>Сейчас</h2><p class="none">Никто не работает.</p></section><section><h2>Ресурсы</h2>${resources()}</section></div>` : `<div class="rail now">${nowBlock()}</div>`;
    if (cur.screen === 'designs') return designList();
    if (cur.screen === 'settings') return settingsList();
    if (cur.screen === 'questions') return inboxList();
    return '';
  }
  function paneHtml() {
    if (shell.over === 'projects') return projectsPage();
    if (shell.proj !== HOME) return `<div class="scroll"><div class="digest">${notice(`Демо-данные есть только у ${HOME}`, `Проект ${shell.proj} в прототипе не открывается. В консоли здесь был бы его раздел «${NAV.find(([id]) => id === cur.screen)[1]}».`, `${btn('pick-proj', `Вернуться в ${HOME}`, { arg: HOME, kind: 'main', ic: 'left' })}${btn('all-projects', 'Все проекты')}`)}</div></div>`;
    if (failed()) return `<div class="scroll"><div class="${TPL[cur.screen] === 'doc' ? 'digest' : 'state-wrap'}">${errorState()}</div></div>`;
    if (cur.screen === 'chat') return chatPane();
    if (cur.screen === 'board') return boardPane();
    if (cur.screen === 'team') return teamPane();
    if (cur.screen === 'analytics') return analyticsPane();
    if (cur.screen === 'settings') return settingsPane();
    if (cur.screen === 'designs') {
      if (loadingScene()) return `<div class="scroll"><div class="dv">${sk(1, 'sk-title')}${sk(1, 'sk-stage')}</div></div>`;
      return cur.scene === 'empty' ? `<div class="scroll">${notice('Дизайнов пока нет', 'Они появятся, когда команда приложит экраны к задаче.', btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' }))}</div>` : viewer();
    }
    if (loadingScene()) return cur.screen === 'home' ? `<div class="scroll"><div class="digest">${sk(1, 'sk-hero')}${sk(3, 'sk-text')}${sk(1, 'sk-axis')}</div></div>` : `<div class="scroll"><div class="q">${sk(1, 'sk-title')}${sk(4, 'sk-text')}</div></div>`;
    return cur.screen === 'home' ? digest() : questionsPane();
  }
  /** Which template the body takes and, on the phone, which of the two steps is on the screen. */
  function layout() {
    const here = !elsewhere();
    app.dataset.screen = cur.screen; app.dataset.theme = cur.theme; app.dataset.motion = cur.motion; app.dataset.scene = cur.scene;
    app.dataset.tpl = here ? TPL[cur.screen] : 'doc';
    const atList = (cur.screen === 'questions' && !ui.qOpen) || (cur.screen === 'designs' && !ui.dOpen) || (cur.screen === 'settings' && !ui.sOpen);
    app.dataset.view = here && atList && !failed() ? 'list' : 'pane';
    app.toggleAttribute('data-deep', deep()); app.toggleAttribute('data-zoom', ui.zoom && cur.screen === 'designs' && !narrow());
    list.setAttribute('aria-label', { chat: 'Коротко о проекте', board: 'Команда сейчас', designs: 'Список дизайнов', settings: 'Разделы настроек' }[cur.screen] ?? 'Ждут вас');
    side.setAttribute('aria-label', cur.screen === 'team' ? 'Роль и ресурсы' : 'В работе');
    body.setAttribute('aria-busy', String(loadingScene()));
  }
  function paintToast() {
    const p = ui.pending;
    const shown = p && !pane.querySelector(`[data-receipt="${p.id}"]`) && !pane.querySelector('.card [data-act="undo"], .verdict ~ .state-act [data-act="undo"]');
    const html = shown ? `<div class="toast-in"><p>${icon('check')}<span><span class="t-long">Ответ на </span><span class="num">#${p.id}</span> записан</span></p>${btn('undo', 'Отменить', { ic: 'undo' })}<i class="drain" style="--el:${Date.now() - p.at}ms"></i></div>` : '';
    if (Boolean(html) !== Boolean(toast.firstChild) || !shown) toast.innerHTML = html;
  }
  /** What every screen needs chosen before it is drawn. */
  function defaults() {
    if (cur.screen !== 'questions' || loadingScene() || !known()) return;
    if (!rows().some((q) => q.id === ui.sel)) ui.sel = left()[0]?.id ?? rows()[0]?.id ?? null;
    if (ui.view === 'info') { if (!news().some((n) => n.id === ui.nSel)) ui.nSel = narrow() ? null : news()[0]?.id ?? null; if (ui.nSel && (!narrow() || ui.qOpen)) ui.read.add(ui.nSel); }
    if (ui.view === 'done' && !decisions().some((d) => d.id === ui.decSel)) ui.decSel = narrow() ? null : decisions()[0]?.id ?? null;
  }
  /** What is measured after the markup is in place. */
  function fit() { fitNav(); fitAxis(); drawCharts(); }
  const focusFirst = (...sels) => { for (const s of sels) { const el = s && [...app.querySelectorAll(s)].find((x) => x.offsetParent); if (el) { el.focus({ preventScroll: el.matches('h1, h2') }); return el; } } return null; };
  /** Repaints everything and keeps what the hand holds: focus, typed text, scroll. `how` names the pane's entrance. */
  function paint(how, focusSel, threadHow) {
    const active = root.activeElement;
    const keep = active && app.contains(active) && !layer.contains(active) ? { act: active.dataset.act, arg: active.dataset.arg, id: active.id, at: active.selectionStart, head: pane.contains(active) && active.matches('h1') } : null;
    const scrolls = how ? [] : [...pane.querySelectorAll('.scroll')].map((s) => s.scrollTop);
    const oldThread = pane.querySelector('.thread'); const was = oldThread ? { top: oldThread.scrollTop, end: nearEnd(oldThread) } : null;
    defaults(); layout(); paintTop();
    list.innerHTML = listHtml();
    side.innerHTML = elsewhere() ? '' : cur.screen === 'chat' ? `<div class="rail">${railWork()}</div>` : cur.screen === 'team' ? teamRail() : '';
    pane.innerHTML = paneHtml();
    pane.querySelectorAll('.scroll').forEach((s, i) => { if (scrolls[i]) s.scrollTop = scrolls[i]; });
    if (cur.screen === 'chat' && !elsewhere()) { grow(); tick(); placeThread(threadHow ?? (how || !was ? 'arrive' : 'keep'), was); }
    fit();
    if (how) anim(pane.querySelector('[data-enter]'), ...ENTER[how]);
    paintToast();
    if (focusSel) { focusFirst(focusSel); return; }
    const target = keep?.id ? root.getElementById(keep.id) : keep?.act ? app.querySelector(`[data-act="${keep.act}"]${keep.arg != null ? `[data-arg="${CSS.escape(keep.arg)}"]` : ''}`) : keep?.head ? pane.querySelector('h1[tabindex]') : null;
    if (target) { target.focus({ preventScroll: true }); if (keep.at != null && target.setSelectionRange && target.type !== 'email' && target.type !== 'time' && target.type !== 'url') target.setSelectionRange(keep.at, keep.at); }
  }
  const grow = () => { const f = pane.querySelector('#d-msg'); if (f) { f.style.height = 'auto'; f.style.height = `${Math.min(f.scrollHeight, 168)}px`; } };

  // ---------- actions ----------
  function go(screen, how = 'swap', focusSel) {
    const moved = screen !== cur.screen;
    if (moved && screen !== 'questions') ui.qOpen = false;
    if (moved && screen !== 'designs') { ui.dOpen = false; ui.dFirst = false; }
    if (moved && screen !== 'settings') ui.sOpen = false;
    cur.screen = screen; ui.zoom = false; ui.keys = false; ui.form = null;
    paint(how, focusSel);
    if (moved) cur.onNavigate?.(screen);
  }
  function commit() { if (ui.pending) { clearTimeout(ui.pending.timer); timers.delete(ui.pending.timer); ui.pending = null; } }
  function answer(id, text) {
    commit(); ui.answered.set(id, text);
    ui.pending = { id, at: Date.now(), timer: later(() => { ui.pending = null; paint(); }, UNDO_MS) };
    say(`Ответ на #${id} записан: ${text}. Отменить можно в течение десяти секунд.`);
  }
  function undo() {
    const p = ui.pending; if (!p) return;
    commit(); ui.answered.delete(p.id); ui.gone.delete(p.id);
    const d = designs.find((x) => x.issue === p.id); if (d) delete ui.dState[d.key];
    say(`Ответ на #${p.id} отменён.`);
    if (cur.screen === 'designs' && d) { ui.dSel = d.key; paint('swap', '[data-approve]'); }
    else if (cur.screen === 'questions' || cur.screen === 'home') { ui.sel = p.id; ui.view = 'wait'; ui.qOpen = true; settle(list, () => go('questions', 'swap', '.pane h1')); }
    else paint();
  }
  /** Leaves the answered item: its row goes, the list closes the gap and the next page rises. */
  function nextQuestion() {
    const from = ui.sel; const next = left()[0];
    const row = list.querySelector(`[data-key="q${from}"]`);
    const move = () => {
      settle(list, () => { ui.gone.add(from); ui.sel = next?.id ?? null; if (!next) ui.qOpen = false; paint('next', next || !narrow() ? '.pane h1' : '.list h1'); });
    };
    const out = anim(row, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-16px)' }], 160, { fill: 'forwards' });
    if (out) out.onfinish = move; else move();
  }
  function approve(key, text = 'Утверждено') {
    const d = dOf(key); ui.dState[key] = text === 'Утверждено' ? 'approved' : 'rejected'; ui.form = null;
    answer(d.issue, text);
  }
  function nextDesign(step = 1) {
    const w = waiting();
    if (step === 1 && ui.answered.has(dOf(ui.dSel)?.issue)) { ui.gone.add(dOf(ui.dSel).issue); ui.dSel = w[0]?.key ?? null; }
    else { const all = designs.filter((d) => groupOf(d) === 'waits' || d.key === ui.dSel); const i = all.findIndex((d) => d.key === ui.dSel); const to = all[i + step]; if (!to) return; ui.dSel = to.key; }
    ui.mode = 'now'; ui.form = null;
    settle(list, () => paint('next', '.pane h1'));
  }
  function setMode(mode) {
    const d = dOf(ui.dSel); if (!d || !hasWas(d)) return;
    const repaint = mode === 'side' || ui.mode === 'side'; ui.mode = mode;
    if (repaint) { paint(); return; }
    const st = pane.querySelector('.dv-stage'); if (st) st.dataset.mode = mode;
    pane.querySelectorAll('[data-act="mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.arg === mode)));
    say(mode === 'was' ? 'Было' : 'Стало');
  }
  function openForm(kind) { const d = dOf(ui.dSel); if (!d || (kind === 'reject' && dState(d) !== 'waits')) return; ui.form = { kind, text: '' }; paint(undefined, '#d-note'); }
  function toggleMarks() { const d = dOf(ui.dSel); if (!d || !hasMarks(d)) return; ui.marks = !ui.marks; paint(); say(ui.marks ? 'Отличия показаны' : 'Отличия скрыты'); }
  function save() {
    ui.saved = clone(ui.set); ui.justSaved = true; say('Настройки сохранены.');
    later(() => { ui.justSaved = false; if (cur.screen === 'settings' && pane.querySelector('[data-bar]')) syncSettings(); }, 2600);
  }

  // chat: the demo walks through the real states of a sent message
  let ticker = null;
  function tick() {
    clearInterval(ticker); timers.delete(ticker); ticker = null;
    if (ui.wait?.state !== 'working') return;
    const show = () => { const el = pane.querySelector('[data-elapsed]'); if (el) el.textContent = `${Math.round((Date.now() - ui.wait.since) / 1000)} с`; };
    ticker = setInterval(show, 1000); timers.add(ticker); show();
  }
  function paintThread(newest, how) {
    if (cur.screen !== 'chat') return;
    const keepDraft = pane.querySelector('#d-msg') === root.activeElement;
    paint(undefined, keepDraft ? '#d-msg' : undefined, how);
    if (newest) anim(pane.querySelector('.msg:last-child'), [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], 320);
    anim(pane.querySelector('.wake'), [{ opacity: 0 }, { opacity: 1 }], 200);
  }
  function waitStep(i) {
    const steps = cur.scene === 'error' ? chatWait.slice(0, 2) : chatWait;
    const mine = ui.msgs.findLast((m) => m.from === 'you');
    if (i >= steps.length) {
      if (cur.scene === 'error') { ui.wait = { state: 'failed' }; paintThread(false); return; }
      ui.wait = null; ui.msgs.push({ from: 'pm', at: TIME, took: `${Math.round(sum(chatWait.map((w) => w.ms)) / 1000)} с`, text: chatReply });
      // A reader who scrolled up is not moved: the new answer waits behind a button.
      const t = pane.querySelector('.thread'); const away = cur.screen === 'chat' && t && !nearEnd(t);
      if (away) ui.newReply = true;
      paintThread(!away, away ? 'keep' : 'reply'); return;
    }
    ui.wait = { ...steps[i], since: Date.now() }; if (i > 0 && mine) mine.sending = false;
    paintThread(i === 0, i === 0 ? 'sent' : 'keep');
    later(() => waitStep(i + 1), steps[i].ms);
  }
  function send(text) {
    const t = text.trim(); if (!t || (ui.wait && ui.wait.state !== 'failed')) return;
    if (cur.scene === 'empty') { cur.scene = 'normal'; ui.msgs = []; }
    ui.msgs.push({ from: 'you', at: TIME, text: t, sending: true }); ui.draft = ''; ui.newReply = false;
    waitStep(0);
  }
  const toChat = (draft) => { ui.draft = draft; go('chat', 'swap', '#d-msg'); };

  const acts = {
    nav: (arg) => leave(() => { const menu = Boolean(shell.layer); closeLayer(false); ui.qOpen = false; ui.dOpen = false; ui.sOpen = false; go(arg, 'swap'); if (menu) focusFirst('.pane [tabindex="-1"]', `.top [data-nav][data-arg="${arg}"]`, '[data-act="layer"][data-arg="more"]'); }),
    layer: (arg) => { if (shell.layer?.kind === arg) closeLayer(); else { closeLayer(false); openLayer(arg); } },
    'close-layer': () => closeLayer(),
    dialog: (arg) => openLayer({ limits: 'limits', account: 'acct-settings' }[arg] ?? arg),
    'pick-proj': (arg) => leave(() => { shell.proj = arg; shell.over = null; closeLayer(false); paint('swap'); focusFirst('.top .proj'); say(`Открыт проект ${arg}.`); }),
    'all-projects': () => leave(() => { shell.over = 'projects'; closeLayer(false); paint('swap', '.pane h1'); }),
    theme: (arg) => { cur.theme = arg; app.dataset.theme = arg; cur.onTheme?.(arg); layer.querySelectorAll('[data-act="theme"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.arg === arg))); say(arg === 'dark' ? 'Тёмная тема' : 'Светлая тема'); },
    view: (arg) => { ui.view = arg; ui.qOpen = false; if (cur.screen === 'questions') paint('swap'); else go('questions'); focusFirst(`[data-act="view"][data-arg="${arg}"]`); },
    unfilter: () => { ui.projFilter = false; settle(list, () => paint(undefined, '[data-act="refilter"]')); say('Показаны все проекты.'); },
    refilter: () => { ui.projFilter = true; settle(list, () => paint(undefined, '[data-act="unfilter"]')); say(`Показан только ${HOME}.`); },
    'in-turn': () => { ui.view = 'wait'; ui.sel = left()[0]?.id ?? null; ui.qOpen = true; go('questions', narrow() ? 'push' : 'next', '.pane h1'); },
    'open-q': (arg) => leave(() => { const was = cur.screen; closeLayer(false); ui.view = 'wait'; ui.sel = Number(arg); ui.qOpen = true; if (qOf(arg)?.project) ui.projFilter = false; if (ui.gone.has(ui.sel)) ui.gone.delete(ui.sel); go('questions', narrow() ? 'push' : 'swap', was === 'questions' && !narrow() ? undefined : '.pane h1'); }),
    'open-n': (arg) => { ui.nSel = arg; ui.qOpen = true; paint(narrow() ? 'push' : 'swap', narrow() ? '.pane h1' : undefined); },
    'open-dec': (arg) => { ui.decSel = Number(arg); ui.qOpen = true; paint(narrow() ? 'push' : 'swap', narrow() ? '.pane h1' : undefined); },
    'to-decided': () => { ui.view = 'done'; ui.qOpen = false; go('questions', 'swap', '[data-act="view"][data-arg="done"]'); },
    back: () => {
      if (cur.screen === 'designs') {
        const from = ui.dBack; ui.dBack = null; ui.dOpen = false;
        if (from) { ui.qOpen = from.qOpen; go(from.screen, 'pop', from.screen === 'chat' ? '#d-msg' : '.pane h1'); } else paint('pop', `[data-act="open-d"][data-arg="${ui.dSel}"]`);
      } else if (cur.screen === 'settings') { ui.sOpen = false; paint('pop', `[data-act="sec"][data-arg="${ui.sec}"]`); }
      else { const id = ui.sel; if (ui.view === 'wait' && ui.answered.has(id)) ui.gone.add(id); ui.qOpen = false; paint('pop', ui.view === 'info' ? `[data-act="open-n"][data-arg="${ui.nSel}"]` : ui.view === 'done' ? `[data-act="open-dec"][data-arg="${ui.decSel}"]` : `[data-act="open-q"][data-arg="${id}"]`); }
    },
    answer: (arg) => {
      const [id, text] = String(arg).split(':'); const q = qOf(id);
      const picked = q.options?.find((o) => o.id === (ui.picked[q.id] ?? q.options.find((x) => x.advised)?.id));
      answer(q.id, text ?? picked.label); paint(undefined, '[data-next]');
      anim(pane.querySelector('.receipt'), RISE, 240);
    },
    undo, 'next-q': nextQuestion, 'next-d': () => nextDesign(1),
    talk: (arg) => toChat(`По вопросу #${arg}: `),
    'ask-task': (arg) => toChat(`Что с задачей #${arg}?`),
    'ask-dec': (arg) => toChat(`По решению #${arg}: `),
    'ask-job': (arg) => toChat(`Что случилось с заданием «${arg}»?`),
    follow: (arg) => {
      const [kind, id] = arg.split(':');
      if (kind === 'nav') acts.nav(id); else if (kind === 'q') acts['open-q'](id); else if (kind === 'design') acts['view-design'](id);
      else acts['open-task'](kind === 'pr' ? tasks.find((t) => String(t.pr) === id)?.id ?? id : id);
    },
    'more-links': (arg) => { ui.linksOpen.add(arg); paint(undefined, undefined, 'keep'); pane.querySelector(`[data-links="${arg}"] li:nth-child(6) .lrow`)?.focus({ preventScroll: true }); },
    'to-reply': () => { const t = pane.querySelector('.thread'); ui.newReply = false; pane.querySelector('.fresh')?.remove(); if (t) { placeThread('reply'); t.focus({ preventScroll: true }); } },
    'view-design': (arg) => leave(() => { ui.dBack = cur.screen === 'designs' ? null : { screen: cur.screen, qOpen: ui.qOpen }; closeLayer(false); ui.dSel = arg; ui.mode = 'now'; ui.dOpen = true; ui.dFirst = Boolean(ui.dBack); go('designs', narrow() ? 'push' : 'swap', '.pane h1'); }),
    'open-d': (arg) => { ui.dSel = arg; ui.dOpen = true; ui.dFirst = false; ui.dBack = null; ui.mode = 'now'; ui.form = null; paint(narrow() ? 'push' : 'swap', narrow() ? '.pane h1' : undefined); },
    approve: (arg) => {
      approve(arg);
      if (cur.screen === 'designs') { settle(list, () => paint(undefined, '[data-next]')); anim(pane.querySelector('.receipt'), RISE, 240); } else paint();
    },
    reject: () => openForm('reject'), comment: () => openForm('comment'),
    'form-cancel': () => { const k = ui.form?.kind; ui.form = null; paint(undefined, `[data-act="${k}"]`); },
    'ask-screens': (arg) => { ui.asked.add(arg); paint(); say('Просьба отправлена дизайнеру.'); },
    mode: setMode, dev: (arg) => { ui.dev = arg; paint(); }, marks: toggleMarks,
    zoom: () => { ui.zoom = !ui.zoom; paint(undefined, '[data-act="zoom"]'); },
    keys: () => { ui.keys = !ui.keys; paint(undefined, '[data-act="keys"]'); },
    fold: (arg) => { const b = list.querySelector(`[data-act="fold"][data-arg="${arg}"]`); ui.fold[arg] = b.getAttribute('aria-expanded') !== 'true'; paint(); },
    'toggle-task': (arg) => { const id = Number(arg); ui.openTask = ui.openTask === id ? null : id; settle(pane, () => paint()); anim(pane.querySelector('.tasks .more-in'), DROP, 200); },
    'open-task': (arg) => leave(() => { const id = Number(arg); closeLayer(false); ui.openTask = id; if ([...tasks, ...ui.added].find((t) => t.id === id)?.lane === 'done') ui.doneOpen = true; go('board', 'swap', `[data-act="toggle-task"][data-arg="${id}"]`); }),
    'toggle-done': () => { ui.doneOpen = !ui.doneOpen; paint(); },
    'add-task': () => { ui.adding = true; paint(undefined, '#d-new'); },
    'add-cancel': () => { ui.adding = false; paint(undefined, '[data-act="add-task"]'); },
    prompt: (arg) => send(arg),
    'chat-retry': () => { ui.wait = null; const last = ui.msgs.findLast((m) => m.from === 'you'); if (ui.msgs.at(-1) !== last) { paint(undefined, '#d-msg'); return; } waitStep(1); pane.querySelector('#d-msg')?.focus(); },
    retry: () => { ui.reloading = true; paint(); later(() => { ui.reloading = false; paint('swap', '.pane h1'); }, 900); },
    role: (arg) => {
      if (narrow()) { openLayer('role', { role: arg }); return; }
      ui.role = ui.role === arg ? null : arg; paint(); anim(side.querySelector('.role'), RISE, 200);
      if (ui.role) say(`${teamRoles.find((r) => r.key === arg).role}: подробности открыты в боковой колонке.`);
    },
    'role-close': () => { if (shell.layer) { closeLayer(); return; } const r = ui.role; ui.role = null; paint(undefined, `[data-act="role"][data-arg="${r}"]`); },
    'team-view': (arg) => { ui.teamView = arg; paint(); },
    pause: () => { ui.paused = true; paint(undefined, '[data-act="resume"]'); say('Команда на паузе.'); },
    resume: () => { ui.paused = false; paint(undefined, '[data-act="pause"]'); say('Команда работает.'); },
    start: () => { ui.started = true; paint(undefined, '[data-act="pause"]'); say('Команда запущена.'); },
    fix: () => { ui.reloading = true; paint(); later(() => { ui.reloading = false; ui.fixed = true; paint('swap', '.pane h1'); say('Раннер на связи, команда работает.'); }, 900); },
    'toggle-job': (arg) => { ui.openJob = ui.openJob === arg ? null : arg; settle(pane, () => paint()); anim(pane.querySelector('.runs .more-in'), DROP, 200); },
    'run-now': (arg) => { ui.ranNow.add(arg); ui.openJob = null; settle(pane, () => paint(undefined, '.runs .run')); say('Задание запущено.'); },
    period: (arg) => { ui.period = arg; paint(); say(`Период: ${analytics[arg].name}.`); },
    table: (arg) => { ui.table[arg] = !ui.table[arg]; paint(); },
    sec: (arg) => { ui.sec = arg; ui.sOpen = true; paint(narrow() ? 'push' : 'swap', narrow() ? '.pane h1' : undefined); },
    'to-settings': (arg) => { closeLayer(false); ui.sec = arg; ui.sOpen = true; go('settings', narrow() ? 'push' : 'swap', '.pane h1'); },
    step: (arg) => {
      const [path, by] = arg.split(':'); const v = Number(getPath(ui.set, path)); const next = Math.max(0, (Number.isFinite(v) ? v : 0) + Number(by));
      setPath(ui.set, path, next); const input = pane.querySelector(`#${fid(path)}`); if (input) input.value = next; syncSettings();
    },
    save: () => { save(); paint(undefined, '.pane h1'); },
    discard: () => { ui.set = clone(ui.saved); paint(undefined, '.pane h1'); say('Изменения отменены.'); },
    'guard-drop': () => { const then = shell.layer.then; ui.set = clone(ui.saved); closeLayer(false); then(); },
    'guard-save': () => { const then = shell.layer.then; save(); closeLayer(false); then(); },
    unarchive: () => { ui.archived = false; paint(undefined, '.pane h1'); say('Проект возвращён из архива.'); },
  };

  function onClick(e) {
    const t = e.target.closest('[data-act]'); if (!t || t.disabled || !app.contains(t)) return;
    acts[t.dataset.act]?.(t.dataset.arg);
  }
  function onSubmit(e) {
    e.preventDefault(); const kind = e.target.dataset.form;
    if (kind === 'chat') { send(ui.draft); return; }
    if (kind === 'settings') { if (changed().length && !invalid().length) acts.save(); return; }
    if (kind === 'archive') {
      const l = shell.layer;
      if ((l.text ?? '').trim() !== HOME) { l.error = true; const f = e.target.querySelector('.f'); f.classList.add('bad'); f.querySelector('.f-err').hidden = false; f.querySelector('.in').setAttribute('aria-invalid', 'true'); say(`Имя не совпадает. Введите ${HOME}.`); return; }
      ui.archived = true; ui.paused = true; closeLayer(false); paint(undefined, '.pane h1'); say('Проект в архиве.'); return;
    }
    if (kind === 'add') {
      const v = e.target.querySelector('input').value.trim(); if (!v) return;
      const id = 240 + ui.added.length; ui.added.push({ id, title: v, lane: 'next', size: 'не оценена' }); ui.adding = false;
      paint(undefined, `[data-act="toggle-task"][data-arg="${id}"]`); anim(pane.querySelector(`[data-key="t${id}"]`), [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], 240); say(`Задача #${id} добавлена в «Дальше».`); return;
    }
    const d = dOf(ui.dSel); const text = ui.form.text.trim(); if (!text) return;
    if (kind === 'reject') { approve(d.key, `Отклонено: ${text}`); settle(list, () => paint(undefined, '[data-next]')); return; }
    (ui.notes[d.key] ??= []).push({ who: 'Вы', text }); ui.form = null; paint(undefined, '[data-act="comment"]'); say('Комментарий добавлен.');
  }
  function onInput(e) {
    const t = e.target; const kind = t.dataset.in;
    if (t.dataset.set) {
      const raw = t.type === 'checkbox' ? t.checked : t.value;
      setPath(ui.set, t.dataset.set, 'num' in t.dataset && /^\d+$/.test(raw.trim()) ? Number(raw) : raw);
      syncSettings(); return;
    }
    if (kind === 'draft') { ui.draft = t.value; grow(); const b = t.form.querySelector('[type=submit]'); b.disabled = !t.value.trim() || Boolean(ui.wait && ui.wait.state !== 'failed'); }
    else if (kind === 'note' && ui.form) { ui.form.text = t.value; t.form.querySelector('[type=submit]').disabled = !t.value.trim(); }
    else if (kind === 'find') { ui.query = t.value; list.querySelector('.groups').innerHTML = designGroups(); }
    else if (kind === 'find-dec') { ui.findDec = t.value; list.querySelector('.groups').innerHTML = decRows(); }
    else if (kind === 'repo-find') { ui.repoFind = t.value; pane.querySelector('[data-repos]').innerHTML = repoRows(); }
    else if (kind === 'sw-find') { shell.layer.find = t.value; shell.layer.active = 0; layer.querySelector('#d-sw-list').innerHTML = swList(); markActive(); }
    else if (kind === 'archive-name') { shell.layer.text = t.value; if (shell.layer.error) { shell.layer.error = false; const f = t.closest('.f'); f.classList.remove('bad'); f.querySelector('.f-err').hidden = true; t.removeAttribute('aria-invalid'); } }
    else if (kind === 'pick') { ui.picked[t.dataset.arg] = t.value; }
  }
  const typing = (el) => el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'radio' && el.type !== 'checkbox');
  const ROWS = '.rows .row, .tasks .task, .runs .run, .nowl .nrow, .tops .top-row, .lrows .lrow';
  function onKey(e) {
    const t = e.target;
    if (e.key === 'Tab' || e.key.startsWith('Arrow') || !typing(t)) app.dataset.kb = '';
    if (shell.layer) { layerKey(e); return; }
    if (t.id === 'd-msg' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(ui.draft); return; }
    if (e.key === 'Escape') {
      if (ui.keys) { acts.keys(); } else if (ui.form) { acts['form-cancel'](); e.preventDefault(); } else if (ui.adding) { acts['add-cancel'](); } else if (ui.zoom) { acts.zoom(); } else if (deep()) { acts.back(); }
      else if (typing(t) && t.dataset.in === 'find' && ui.query) { ui.query = ''; paint(); } else if (typing(t) && t.dataset.in === 'find-dec' && ui.findDec) { ui.findDec = ''; paint(); }
      else if (cur.screen === 'team' && ui.role) { acts['role-close'](); }
      return;
    }
    if (typing(t) || e.metaKey || e.ctrlKey || e.altKey) return;
    // Arrow keys walk the rows of a list and the nodes of the diagram.
    const row = t.closest?.(ROWS);
    if (row && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const all = [...row.closest('.list, .pane, .side').querySelectorAll(ROWS)]; const to = all[all.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (to) { e.preventDefault(); to.focus(); } return;
    }
    const node = t.closest?.('.node');
    if (node && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { const all = [...pane.querySelectorAll('.node')]; const to = all[all.indexOf(node) + (e.key === 'ArrowRight' ? 1 : -1)]; if (to) { e.preventDefault(); to.focus(); } return; }
    if (cur.screen !== 'designs' || cur.scene !== 'normal' || elsewhere()) return;
    const k = e.key.toLowerCase();
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); nextDesign(e.key === 'ArrowRight' ? 1 : -1); }
    else if (k === 'b' || k === 'и') { setMode(ui.mode === 'was' ? 'now' : 'was'); }
    else if (k === 'd' || k === 'в') { toggleMarks(); }
    else if (k === 'z' || k === 'я') { if (!narrow()) acts.zoom(); }
    else if (k === 'a' || k === 'ф') { pane.querySelector('[data-approve]')?.focus(); }
    else if (k === 'r' || k === 'к') { e.preventDefault(); openForm('reject'); }
    else if (k === 'c' || k === 'с') { e.preventDefault(); openForm('comment'); }
    else if (e.key === '?' || e.key === ',') { acts.keys(); }
    else if (e.key === '/' || e.key === '.') { const f = list.querySelector('[data-in="find"]'); if (f) { e.preventDefault(); if (ui.zoom) acts.zoom(); list.querySelector('[data-in="find"]').focus(); } }
  }
  // Holding the picture shows «Было» for as long as it is held (mouse and pen only, a finger scrolls).
  let held = null;
  function onDown(e) {
    delete app.dataset.kb;
    const pic = e.target.closest?.('[data-hold]'); if (!pic || e.pointerType === 'touch' || e.button !== 0 || ui.mode === 'side') return;
    held = ui.mode; setMode(held === 'was' ? 'now' : 'was'); e.preventDefault();
  }
  function onUp() { if (held) { setMode(held); held = null; } }
  function onPoint(e) {
    if (cur.screen !== 'designs') return;
    const el = e.target.closest?.('.mk, .changes.linked li');
    if (el || e.type === 'pointerout' || e.type === 'focusout') light(el && (e.type === 'pointerover' || e.type === 'focusin') ? el.dataset.n : null);
  }
  function onScroll(e) { if (ui.newReply && e.target.classList?.contains('thread') && nearEnd(e.target)) { ui.newReply = false; pane.querySelector('.fresh')?.remove(); } }

  app.addEventListener('click', onClick); app.addEventListener('submit', onSubmit); app.addEventListener('input', onInput);
  app.addEventListener('keydown', onKey); app.addEventListener('pointerdown', onDown); app.addEventListener('pointerup', onUp); app.addEventListener('pointerleave', onUp); app.addEventListener('pointercancel', onUp);
  app.addEventListener('pointerover', onPoint); app.addEventListener('pointerout', onPoint); app.addEventListener('focusin', onPoint); app.addEventListener('focusout', onPoint);
  app.addEventListener('scroll', onScroll, true);

  // Repaint when the width crosses a layout step, because the markup differs there; otherwise only refit what is measured.
  const step = () => (narrow() ? 0 : wide() ? 4 : beside() ? 3 : roomy() ? 2 : 1);
  let lastStep = step(); let lastWidth = app.clientWidth;
  const watch = new ResizeObserver(() => {
    const s = step(); const w = app.clientWidth;
    if (s !== lastStep) { lastStep = s; lastWidth = w; if (shell.layer) closeLayer(false); paint(); return; }
    if (w !== lastWidth) { lastWidth = w; if (shell.layer) closeLayer(false); fit(); }
  });
  watch.observe(app);
  // The bar is measured again when the real font arrives: its words get wider.
  async function refit() { await document.fonts?.ready; if (app.isConnected) fit(); }

  /** A new scene starts the demo over. The chat's error scene is a message that got no answer. */
  function scene() {
    ui = fresh();
    if (cur.scene === 'error') { ui.msgs = ui.msgs.slice(0, 3); ui.wait = { state: 'failed' }; }
    if (cur.scene !== 'normal') ui.dSel = null;
  }
  scene(); paint(); void refit();

  return {
    set(patch) {
      const next = { ...cur, ...patch };
      const same = ['screen', 'theme', 'motion', 'scene'].every((k) => next[k] === cur[k]);
      const sceneChanged = next.scene !== cur.scene; const screenChanged = next.screen !== cur.screen;
      cur = next;
      if (same) return;
      if (sceneChanged) { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers.clear(); if (shell.layer) closeLayer(false); scene(); }
      if (screenChanged) { ui.zoom = false; ui.form = null; ui.qOpen = false; ui.dOpen = false; ui.sOpen = false; ui.dFirst = false; ui.dBack = null; if (shell.layer) closeLayer(false); }
      paint(screenChanged ? 'swap' : undefined);
    },
    destroy() { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); watch.disconnect(); app.remove(); },
  };
}
