/** Direction B, «Разбор»: one queue of what waits, a quiet page beside it, one main action, then the next item. */
import { NOW, project, projects, team, questions, designs, tasks, runs, chat, chatPrompts, chatWait, chatReply, chatFail } from './content.js';
import { shot } from './shots.js';

export const meta = { id: 'b', name: 'Разбор', line: 'Одна очередь того, что ждёт, и спокойная страница рядом: решили — следующее.' };

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, [one, few, many]) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const waitsFor = (age) => (age === 'вчера' ? 'ждёт со вчера' : `ждёт ${age}`);
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const TIME = NOW.split(', ')[1];
const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
/** Light markdown: paragraphs, «- » lists and **bold**. Escapes first. */
const md = (text) => text.split('\n\n').map((block) => {
  const lines = block.split('\n');
  return lines.every((l) => l.startsWith('- ')) ? `<ul>${lines.map((l) => `<li>${bold(l.slice(2))}</li>`).join('')}</ul>` : `<p>${bold(block)}</p>`;
}).join('');

// One icon set: 20 px grid, 1.6 stroke, round caps and joins, no fills.
const ICON = {
  inbox: '<path d="M3 11.5 5.2 4.5h9.6L17 11.5v3.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 11.5h4a3 3 0 0 0 6 0h4"/>',
  chat: '<path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9.5L6 16.5v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z"/>',
  board: '<path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h8"/>',
  designs: '<rect x="2.5" y="4.5" width="10" height="8" rx="1"/><path d="M5 15.5h5"/><rect x="14.5" y="7.5" width="3.5" height="8" rx="1"/>',
  check: '<path d="M4.5 10.5 8 14l7.5-8"/>',
  undo: '<path d="M7 4.5 3.5 8 7 11.5"/><path d="M3.5 8h8a4.25 4.25 0 0 1 0 8.5H9"/>',
  right: '<path d="M4 10h12M11.5 5.5 16 10l-4.5 4.5"/>',
  left: '<path d="M16 10H4M8.5 5.5 4 10l4.5 4.5"/>',
  chev: '<path d="M7.5 5l5 5-5 5"/>',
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
  zoom: '<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>',
  pen: '<path d="M4 16l.8-3.4L13.5 4a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L7.4 15.2z"/>',
  retry: '<path d="M16 10a6 6 0 1 1-2-4.5"/><path d="M14.5 2.5V6H11"/>',
  advice: '<path d="M6 3.5h8v13l-4-3-4 3z"/>',
  home: '<path d="M3.5 9.5 10 4l6.5 5.5V16h-13z"/><path d="M8 16v-4h4v4"/>',
  help: '<circle cx="10" cy="10" r="6.5"/><path d="M8.2 8.3a1.9 1.9 0 1 1 2.8 1.7c-.6.4-1 .8-1 1.5M10 13.7v.1"/>',
};
const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 20 20" aria-hidden="true">${ICON[name]}</svg>`;

const NAV = [['home', 'Сегодня', 'home'], ['questions', 'Ждут вас', 'inbox'], ['chat', 'Чат', 'chat'], ['board', 'Доска', 'board'], ['designs', 'Дизайн', 'designs']];
const KIND = { decision: 'Решение', design: 'Дизайн', action: 'Действие', release: 'Выпуск' };
const LANES = [['blocked', 'Блокеры'], ['doing', 'В работе'], ['review', 'Ревью'], ['next', 'Дальше'], ['done', 'Готово']];
const GROUPS = [['waits', 'Ждут вас'], ['working', 'В работе'], ['approved', 'Утверждено'], ['merged', 'Влито']];
const UNDO_MS = 5000;
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const WHAT = { home: 'вопросы', questions: 'вопросы', chat: 'чат', board: 'доску', designs: 'дизайны' };

export function mount(root, state) {
  let cur = { ...state };
  const app = document.createElement('div');
  app.className = 'app';
  app.innerHTML = '<header class="top"></header><div class="body"><aside class="list"></aside><main class="pane"></main><aside class="side" aria-label="В работе"></aside></div><nav class="tabs" aria-label="Разделы"></nav><div class="toast" role="status" aria-live="polite"></div><p class="vh" role="status" aria-live="polite" data-say></p>';
  root.append(app);
  const [top, body, tabs, toast, sayEl] = app.children;
  const [list, pane, side] = body.children;
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const moving = () => cur.motion !== 'off';
  const narrow = () => app.clientWidth < 760;
  const wide = () => app.clientWidth >= 1500;
  const say = (text) => { sayEl.textContent = ''; later(() => { sayEl.textContent = text; }, 30); };

  // ---------- state ----------
  const fresh = () => ({
    answered: new Map(), gone: new Set(), pending: null, sel: null, qOpen: false, picked: {}, reloading: false,
    msgs: chat.map((m) => ({ ...m })), wait: null, draft: '',
    openTask: null, openRun: null, doneOpen: false, adding: false, added: [],
    dSel: designs.find((d) => d.state === 'waits')?.key ?? null, dOpen: false, mode: 'now', dev: null, zoom: false, keys: false, fold: {}, query: '', form: null, notes: {}, dState: {}, asked: new Set(),
  });
  let ui = fresh();

  // The chat's error scene is a failed reply, not a failed load: the rest of the project is known.
  const known = () => cur.scene === 'normal' || (cur.scene === 'error' && cur.screen === 'chat');
  const rows = () => (known() ? questions.filter((q) => !ui.gone.has(q.id)) : []);
  const left = () => (known() ? questions.filter((q) => !ui.answered.has(q.id)) : []);
  const qOf = (id) => questions.find((q) => q.id === Number(id));
  const dOf = (key) => designs.find((d) => d.key === key);
  const dState = (d) => ui.dState[d.key] ?? d.state;
  const groupOf = (d) => { const s = dState(d); return s === 'nopics' || s === 'rejected' ? 'working' : s; };
  const waiting = () => designs.filter((d) => dState(d) === 'waits');
  const deep = () => narrow() && ((cur.screen === 'questions' && ui.qOpen) || (cur.screen === 'designs' && ui.dOpen));

  // ---------- motion ----------
  const anim = (el, frames, ms, more = {}) => (el && moving() ? el.animate(frames, { duration: ms, easing: EASE, fill: 'backwards', ...more }) : null);
  const ENTER = {
    next: [[{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], 320],
    swap: [[{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], 200],
    push: [[{ opacity: 0, transform: 'translateX(32px)' }, { opacity: 1, transform: 'none' }], 260],
    pop: [[{ opacity: 0, transform: 'translateX(-24px)' }, { opacity: 1, transform: 'none' }], 220],
  };
  /** Rows keep their old place for a moment, then settle into the new one (transform only). */
  function settle(el, change) {
    const k = el.getBoundingClientRect().width / el.offsetWidth || 1;
    const before = new Map([...el.querySelectorAll('[data-key]')].map((r) => [r.dataset.key, r.getBoundingClientRect().top]));
    change();
    if (!moving()) return;
    el.querySelectorAll('[data-key]').forEach((r) => {
      const was = before.get(r.dataset.key);
      if (was == null) { anim(r, [{ opacity: 0 }, { opacity: 1 }], 200); return; }
      const d = (was - r.getBoundingClientRect().top) / k;
      if (Math.abs(d) > 1) anim(r, [{ transform: `translateY(${d}px)` }, { transform: 'none' }], 280);
    });
  }

  // ---------- shared pieces ----------
  const notice = (title, text, actions = '', mark = '') => `<div class="state" data-enter>${mark}<h1 tabindex="-1">${esc(title)}</h1><p>${esc(text)}</p>${actions ? `<div class="state-act">${actions}</div>` : ''}</div>`;
  const btn = (act, label, { arg = '', kind = 'quiet', ic = '', attrs = '' } = {}) => `<button type="button" class="btn ${kind}" data-act="${act}"${arg !== '' ? ` data-arg="${esc(arg)}"` : ''} ${attrs}>${ic ? icon(ic) : ''}<span>${esc(label)}</span></button>`;
  const errorState = () => notice(`Не удалось загрузить ${WHAT[cur.screen]}`, 'GitHub или консоль не ответили. Ничего не потеряно: ответы и сообщения хранятся у команды.', btn('retry', 'Повторить', { kind: 'main', ic: 'retry' }), icon('warn', 'mark'));
  const sk = (n, cls = '') => `<div class="sk ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>`;
  const loadingScene = () => cur.scene === 'loading' || ui.reloading;
  const seg = (name, items, value, label) => `<div class="seg" role="group" aria-label="${label}">${items.map(([v, t, ic]) => `<button type="button" data-act="${name}" data-arg="${v}" aria-pressed="${v === value}">${ic ? icon(ic) : ''}<span>${t}</span></button>`).join('')}</div>`;

  /** The receipt replaces the action bar: what was recorded, undo while the window is open, then the way on. */
  function receipt(id, nextLabel, nextAct) {
    const p = ui.pending?.id === id ? ui.pending : null;
    const text = ui.answered.get(id);
    return `<div class="receipt" data-receipt="${id}">${icon('check', 'draw')}<p class="receipt-t"><strong>Ответ записан: ${esc(lower(text))}</strong><span>${p ? 'Команда получит ответ через несколько секунд.' : 'Команда получила ответ.'}</span></p>
      ${p ? btn('undo', 'Отменить', { ic: 'undo' }) : ''}${btn(nextAct, nextLabel, { kind: 'main', ic: 'right', attrs: 'data-next' })}
      ${p ? `<i class="drain" style="--el:${Date.now() - p.at}ms"></i>` : ''}</div>`;
  }

  // ---------- top bar and tabs ----------
  function navItems() {
    const n = left().length;
    return NAV.map(([id, label, ic]) => {
      const on = id === cur.screen;
      return `<button type="button" data-act="nav" data-arg="${id}"${on ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span>${id === 'questions' && n ? `<b class="count" aria-label="${n} ${plural(n, ['вопрос', 'вопроса', 'вопросов'])}">${n}</b>` : ''}</button>`;
    }).join('');
  }
  function paintTop() {
    top.innerHTML = `<p class="brand">${esc(project.name)}</p><nav aria-label="Разделы">${navItems()}</nav><p class="top-state"><i class="live${moving() ? ' on' : ''}" aria-hidden="true"></i>${esc(projects[0].state)}</p>`;
    tabs.innerHTML = navItems();
  }

  // ---------- inbox: the list ----------
  function inboxRow(q, compact = false) {
    const done = ui.answered.has(q.id);
    const metaLine = [KIND[q.kind], ...q.tags.filter((t) => t !== 'Нужны вы'), waitsFor(q.age)].join(' · ');
    return `<li data-key="q${q.id}"><button type="button" class="row${done ? ' done' : ''}" data-act="open-q" data-arg="${q.id}"${!compact && ui.sel === q.id && cur.screen === 'questions' && (!narrow() || ui.qOpen) ? ' aria-current="true"' : ''}>
      <span class="row-mark" aria-hidden="true">${done ? icon('check') : '<i></i>'}</span>
      <span class="row-t">${esc(q.title)}</span>
      <span class="row-m">${done ? esc(ui.answered.get(q.id)) : esc(metaLine)}${!done && q.blocks ? ` · держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}` : ''}</span></button></li>`;
  }
  function inboxList() {
    if (loadingScene()) return `<div class="list-h"><h2>Ждут вас</h2></div>${sk(6, 'sk-rows')}`;
    const all = rows();
    const n = left().length;
    return `<div class="list-h"><h2>Ждут вас</h2><p class="num">${n ? `${plural(n, ['остался', 'осталось', 'осталось'])} ${n}` : 'Очередь пуста'}</p></div>
      ${narrow() && n ? `<div class="list-lead">${btn('in-turn', `Ответить по очереди · ${n}`, { kind: 'main' })}</div>` : ''}
      <ul class="rows" aria-label="Вопросы команды">${all.map((q) => inboxRow(q)).join('')}</ul>`;
  }

  // ---------- inbox: the digest (home) ----------
  const teamRows = () => `<ul class="team">${team.map((t) => `<li><i class="live${t.live && moving() ? ' on' : ''}${t.live ? '' : ' idle'}" aria-hidden="true"></i><span class="team-r">${esc(t.role)}</span><span class="team-d">${esc(t.doing)}</span></li>`).join('')}</ul>`;
  const progress = () => `<div class="prog" role="img" aria-label="Готово ${project.done} из ${project.total}"><i style="--p:${project.done / project.total}"></i></div>`;
  function digest() {
    const n = left().length;
    const decided = [...ui.answered].length;
    const head = n
      ? `<h1 tabindex="-1">${plural(n, ['Вас ждёт', 'Вас ждут', 'Вас ждут'])} <span class="num">${n}</span> ${plural(n, ['решение', 'решения', 'решений'])}</h1>
         <p class="lead">Цель проекта: ${lower(esc(project.goal))}. Команда работает, пока вы отвечаете${left()[0]?.blocks > 1 ? `; первый ответ освободит ${left()[0].blocks} ${plural(left()[0].blocks, ['задачу', 'задачи', 'задач'])} спринта` : ''}.</p>
         <div class="hero-act">${btn('in-turn', `Ответить по очереди · ${n}`, { kind: 'main', ic: 'right' })}${btn('nav', 'Спросить PM', { arg: 'chat' })}</div>`
      : `${icon('check', 'mark draw')}<h1 tabindex="-1">Всё разобрано</h1>
         <p class="lead">${decided ? `Команда получила ${decided} ${plural(decided, ['ответ', 'ответа', 'ответов'])} и продолжает работу.` : 'Команда ни о чём не спрашивает.'} Новые вопросы появятся здесь.</p>
         <div class="hero-act">${btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' })}${btn('nav', 'Написать PM', { arg: 'chat' })}</div>`;
    const first = left()[0];
    const up = first ? `<section class="upnext"><h2>Первым в очереди</h2><button type="button" class="card" data-act="open-q" data-arg="${first.id}"><span class="row-mark" aria-hidden="true"><i></i></span><span class="card-t"><span class="card-k">${esc(KIND[first.kind])} · ${waitsFor(first.age)}${first.blocks ? ` · держит ${first.blocks} ${plural(first.blocks, ['задачу', 'задачи', 'задач'])}` : ''}</span>${esc(first.title)}</span><span class="card-go">Открыть${icon('right')}</span></button></section>` : '';
    const log = decided ? `<section><h2>Что вы решили</h2><ul class="facts">${[...ui.answered].map(([id, text]) => `<li><span class="num">#${id}</span><span>${esc(text)}</span></li>`).join('')}</ul></section>` : '';
    return `<div class="scroll"><div class="digest" data-enter><header class="hero">${head}</header>${up}<div class="digest-cols">${log}
      <section><h2>${esc(project.sprint)}</h2><p class="big num">${project.done} из ${project.total}</p>${progress()}
        <ul class="facts"><li><span>Демо</span><span>${esc(project.demo)}, ${esc(project.demoIn)}</span></li>
        <li><span>Проверки</span><span><button type="button" class="link bad" data-act="nav" data-arg="board">${icon('fail')}${esc(project.ci)}</button></span></li>
        <li><span>Раннер</span><span>${esc(project.runner)}</span></li><li><span>Лимит</span><span class="num">${esc(project.limit)}</span></li><li><span>Расходы</span><span class="num">${esc(project.cost)}</span></li></ul></section>
      <section><h2>Команда сейчас</h2>${teamRows()}
        <h2 class="gap">Проекты</h2><ul class="facts">${projects.map((p) => `<li><span>${esc(p.name)}</span><span>${esc(p.state)} · ${esc(lower(p.line))}</span></li>`).join('')}</ul></section>
    </div></div></div>`;
  }

  // ---------- inbox: one question ----------
  function questionBar(q) {
    if (ui.answered.has(q.id)) { const n = left().length; return receipt(q.id, n ? `${narrow() ? 'Дальше' : 'Следующий'} · ${plural(n, ['остался', 'осталось', 'осталось'])} ${n}` : 'Готово', 'next-q'); }
    const talk = btn('talk', 'Обсудить в чате', { arg: q.id, ic: 'chat' });
    if (q.kind === 'decision') return `${talk}<span class="push"></span>${btn('answer', 'Ответить', { arg: q.id, kind: 'main', ic: 'check' })}`;
    if (q.kind === 'design') return `${talk}<span class="push"></span>${btn('view-design', 'Смотреть дизайн', { arg: q.design, kind: 'main', ic: 'right' })}`;
    if (q.kind === 'release') return `${talk}<span class="push"></span>${btn('answer', 'Не выпускать', { arg: `${q.id}:Не выпускаем` })}${btn('answer', 'Выпустить', { arg: `${q.id}:Выпускаем`, kind: 'main', ic: 'check' })}`;
    return `${talk}<span class="push"></span>${btn('answer', 'Готово, сделано', { arg: `${q.id}:Сделано`, kind: 'main', ic: 'check' })}`;
  }
  function question(q) {
    const idx = rows().findIndex((r) => r.id === q.id);
    const picked = ui.picked[q.id] ?? q.options?.find((o) => o.advised)?.id;
    const facts = [['Задача', `#${q.id}`], q.blocks ? ['Держит', `${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])} спринта`] : null, q.cost ? ['Цена', q.cost] : null, ['Ждёт', q.age === 'вчера' ? 'со вчера' : q.age]].filter(Boolean);
    const done = ui.answered.has(q.id);
    let middle = '';
    if (q.options) {
      middle = `<fieldset class="opts"${done ? ' disabled' : ''}><legend class="vh">Варианты ответа</legend>${q.options.map((o) => `<label class="opt"><input type="radio" name="opt-${q.id}" value="${o.id}" data-in="pick" data-arg="${q.id}"${o.id === picked ? ' checked' : ''}><span class="opt-dot" aria-hidden="true"></span>
        <span class="opt-l">${esc(o.label)}</span><span class="opt-n">${esc(o.note)}</span>${o.advised ? `<span class="opt-a">${icon('advice')}Совет команды</span>` : ''}</label>`).join('')}</fieldset>`;
    } else if (q.design) {
      middle = `<button type="button" class="q-pic" data-act="view-design" data-arg="${q.design}"><span class="shot" aria-hidden="true">${shot(q.design, 'now', narrow() ? 'phone' : 'mac')}</span><span class="q-pic-t">Стало. Сравнить с «Было» — в просмотре дизайна${icon('right')}</span></button>`;
    }
    return `<div class="scroll"><article class="q${q.title.length > 90 ? ' long' : ''}" data-enter>
      <button type="button" class="back" data-act="back">${icon('left')}<span>Ждут вас</span><span class="num">${idx + 1} из ${rows().length}</span></button>
      <header><p class="kicker">${[KIND[q.kind], ...q.tags].map(esc).join(' · ')}</p><h1 tabindex="-1">${esc(q.title)}</h1></header>
      <div class="q-cols"><div class="q-main"><p class="lead">${esc(q.body)}</p>${middle}
        ${q.advice ? `<p class="advice">${icon('advice')}<span><strong>Команда советует.</strong> ${esc(q.advice)}</span></p>` : ''}</div>
        <dl class="q-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl></div>
    </article></div><footer class="act" data-bar>${questionBar(q)}</footer>`;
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
  const message = (m, i) => `<div class="msg ${m.from}${m.sending ? ' sending' : ''}" data-i="${i}">
    <p class="who">${m.from === 'you' ? 'Вы' : 'PM'} · <span class="num">${m.sending ? 'Отправляем…' : esc(m.at)}</span>${m.took ? ` · ответил за ${esc(m.took)}` : ''}</p>
    ${m.from === 'you' ? `<p class="say">${esc(m.text)}</p>` : `<div class="prose">${m.md ? md(m.text) : `<p>${esc(m.text)}</p>`}</div>`}${m.card ? chatCard(m.card) : ''}</div>`;
  function wake() {
    const w = ui.wait;
    if (!w || w.state === 'sending') return '';
    if (w.state === 'failed') return `<div class="wake bad">${icon('fail')}<p>${esc(chatFail.text)}</p>${btn('chat-retry', chatFail.action, { ic: 'retry' })}</div>`;
    return w.state === 'working' ? `<div class="wake work"><i class="live${moving() ? ' on' : ''}" aria-hidden="true"></i><p>${esc(w.text)} · <span class="num" data-elapsed>0 с</span></p></div>` : `<div class="wake">${icon('clock')}<p>${esc(w.text)}</p></div>`;
  }
  function thread() {
    if (cur.scene === 'empty') return `<div class="thread-in">${notice('Спросите PM о проекте', 'PM знает задачи, спринт и ваши решения. Ответ обычно приходит за минуту.')}</div>`;
    return `<div class="thread-in"><p class="day">Сегодня</p>${ui.msgs.map(message).join('')}</div>`;
  }
  function chatPane() {
    if (loadingScene()) return `<div class="scroll"><div class="thread-in">${sk(5, 'sk-chat')}</div></div>`;
    const busy = ui.wait && ui.wait.state !== 'failed';
    const fresh = cur.scene === 'empty' || !ui.wait;
    return `<h1 class="vh">Чат с PM</h1><div class="scroll thread" role="log" aria-label="Разговор с PM" tabindex="0">${thread()}</div>
      <div class="chat-foot"><div class="wake-slot" role="status" aria-live="polite">${wake()}</div>
      ${fresh ? `<ul class="prompts" aria-label="Подсказки" data-scroll-x>${chatPrompts.map((p) => `<li><button type="button" data-act="prompt" data-arg="${esc(p)}">${esc(p)}</button></li>`).join('')}</ul>` : ''}
      <form class="composer" data-form="chat"><label class="vh" for="b-msg">Сообщение PM</label><textarea id="b-msg" rows="1" placeholder="Напишите PM…" data-in="draft">${esc(ui.draft)}</textarea>
      <button type="submit" class="btn main"${busy || !ui.draft.trim() ? ' disabled' : ''}>${icon('right')}<span>Отправить</span></button></form></div>`;
  }
  const railWaits = () => {
    const n = left().length;
    return `<section><h2>Ждут вашего решения</h2>${loadingScene() ? sk(2, 'sk-rows') : n ? `<ul class="rows compact">${left().slice(0, 3).map((q) => inboxRow(q, true)).join('')}</ul><p class="more"><button type="button" class="link" data-act="nav" data-arg="questions">Все вопросы: ${n}${icon('right')}</button></p>` : '<p class="none">Ничего не ждёт вашего решения.</p>'}</section>`;
  };
  const railWork = () => {
    const doing = tasks.filter((t) => t.lane === 'doing');
    return `<section><h2>В работе</h2>${loadingScene() ? sk(2, 'sk-rows') : cur.scene === 'empty' ? '<p class="none">Сейчас ничего не в работе.</p>' : `<p class="rail-line">${esc(project.sprint)} · <span class="num">${project.done} из ${project.total}</span> · демо ${esc(project.demo)}</p>
      <ul class="rows compact">${doing.map((t) => `<li><button type="button" class="row" data-act="open-task" data-arg="${t.id}"><span class="row-mark" aria-hidden="true"><i class="live${moving() ? ' on' : ''}"></i></span><span class="row-t">${esc(t.title)}</span><span class="row-m">#${t.id} · ${esc(t.who)} · ${lower(esc(t.step))}</span></button></li>`).join('')}</ul>
      <p class="more"><button type="button" class="link" data-act="nav" data-arg="board">Открыть доску${icon('right')}</button></p>`}</section>`;
  };

  // ---------- board ----------
  function taskLine(t) {
    const a = ui.answered.get(t.id);
    if (t.lane === 'blocked') return a ? `${icon('check')}<span>Вы ответили: ${esc(lower(a))}</span>` : `<span class="mine">${icon('you')}<span>${esc(t.note)}</span></span>`;
    if (t.ci === 'fail') return `<span class="bad">${icon('fail')}<span>${esc(t.note)}</span></span>`;
    if (t.lane === 'review') return `${icon('ok')}<span>${esc(t.note)} · PR #${t.pr}</span>`;
    if (t.lane === 'doing') return `<i class="live${moving() ? ' on' : ''}" aria-hidden="true"></i><span>${esc(t.who)} · ${esc(lower(t.step))} · <span class="num">${esc(t.since)}</span></span>`;
    return `<span>${esc(t.size)}</span>`;
  }
  function taskMore(t) {
    const q = qOf(t.id); const d = designs.find((x) => x.issue === t.id);
    const run = t.ci === 'fail' ? runs.find((r) => r.state === 'fail') : null;
    const facts = [['Размер', t.size], t.who ? ['Кто', t.who] : null, t.step ? ['Шаг', `${t.step}, ${t.since}`] : null, t.pr ? ['PR', `#${t.pr}`] : null].filter(Boolean);
    return `<div class="more-in"><dl class="inline">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl>
      ${run ? `<p class="bad-text">${esc(run.error)}</p>` : ''}
      <div class="more-act">${q && !ui.answered.has(q.id) && t.lane === 'blocked' ? btn('open-q', q.kind === 'action' ? 'Открыть, что нужно сделать' : 'Ответить на вопрос', { arg: q.id, kind: 'main', ic: 'right' }) : ''}${d ? btn('view-design', 'Смотреть дизайн', { arg: d.key }) : ''}${btn('ask-task', 'Спросить PM о задаче', { arg: t.id, ic: 'chat' })}</div></div>`;
  }
  function taskRow(t) {
    const open = ui.openTask === t.id;
    return `<li data-key="t${t.id}" class="${open ? 'open' : ''}"><button type="button" class="task" data-act="toggle-task" data-arg="${t.id}" aria-expanded="${open}">${icon('chev', 'tw')}<span class="num task-id">#${t.id}</span><span class="task-t">${esc(t.title)}</span><span class="task-s">${taskLine(t)}</span></button>${open ? taskMore(t) : ''}</li>`;
  }
  function runsBlock() {
    const word = { live: 'идёт', done: 'готово', fail: 'не прошло' }; const ic = { live: `<i class="live${moving() ? ' on' : ''}" aria-hidden="true"></i>`, done: icon('check'), fail: icon('fail') };
    return `<section><h2>Задания</h2><ul class="runs">${runs.map((r, i) => `<li class="${ui.openRun === i ? 'open' : ''}"><button type="button" class="run${r.state === 'fail' ? ' failed' : ''}" data-act="toggle-run" data-arg="${i}" aria-expanded="${ui.openRun === i}">${icon('chev', 'tw')}<span class="run-w">${esc(r.what)}</span><span class="run-s">${ic[r.state]}${word[r.state]}</span><span class="num run-at">${esc(r.at)}</span></button>
      ${ui.openRun === i ? `<div class="more-in"><dl class="inline"><div><dt>Начато</dt><dd class="num">${esc(r.at)}</dd></div><div><dt>${r.state === 'live' ? 'Идёт' : 'Заняло'}</dt><dd class="num">${esc(r.took)}</dd></div><div><dt>Стоило</dt><dd class="num">${esc(r.cost)}</dd></div></dl>${r.error ? `<p class="bad-text">${esc(r.error)}</p>` : ''}</div>` : ''}</li>`).join('')}</ul></section>`;
  }
  const nowBlock = () => `<section><h2>Сейчас</h2>${teamRows()}</section>${runsBlock()}<section><h2>Ресурсы</h2><ul class="facts"><li><span>Раннер</span><span>${esc(project.runner)}</span></li><li><span>Лимит</span><span class="num">${esc(project.limit)}</span></li><li><span>Расходы</span><span class="num">${esc(project.cost)}</span></li></ul></section>`;
  function boardPane() {
    if (loadingScene()) return `<div class="scroll"><div class="board">${sk(1, 'sk-title')}${sk(8, 'sk-rows')}</div></div>`;
    if (cur.scene === 'empty') return `<div class="scroll">${notice('Активного спринта нет', 'PM соберёт спринт, когда вы назовёте цель. Напишите ему, что должно получиться.', btn('nav', 'Написать PM', { arg: 'chat', kind: 'main', ic: 'right' }))}</div>`;
    const all = [...tasks, ...ui.added];
    const lane = ([id, label]) => {
      const items = all.filter((t) => t.lane === id); if (!items.length) return '';
      const folded = id === 'done' && !ui.doneOpen;
      const adding = id === 'next' && ui.adding ? `<form class="add" data-form="add"><label class="vh" for="b-new">Новая задача</label><input id="b-new" type="text" placeholder="Что нужно сделать?" autocomplete="off"><button type="submit" class="btn main"><span>Добавить</span></button>${btn('add-cancel', 'Отмена')}</form>` : '';
      return `<section class="lane" data-key="l${id}"><h2>${id === 'done' ? `<button type="button" class="fold" data-act="toggle-done" aria-expanded="${!folded}">${icon('chev', 'tw')}${label} <span class="num">${items.length}</span></button>` : `${label} <span class="num">${items.length}</span>`}</h2>${adding}${folded ? '' : `<ul class="tasks">${items.map(taskRow).join('')}</ul>`}</section>`;
    };
    return `<div class="scroll"><div class="board" data-enter><header class="board-h"><div><h1 tabindex="-1">${esc(project.sprint)}</h1><p class="lead"><span class="num">${project.done} из ${project.total}</span> готово · демо ${esc(project.demo)}, ${esc(project.demoIn)}</p></div>${btn('add-task', 'Новая задача', { kind: 'main', ic: 'plus' })}</header>${progress()}
      ${narrow() ? `<section class="now-mini"><h2>Сейчас</h2>${teamRows()}</section>` : ''}<div class="lanes">${LANES.map(lane).join('')}</div>${narrow() ? `<div class="now-tail">${runsBlock()}</div>` : ''}</div></div>`;
  }

  // ---------- designs ----------
  const devsOf = (d) => ['mac', 'phone'].filter((v) => shot(d.key, 'now', v));
  const devOf = (d) => { const have = devsOf(d); const want = ui.dev ?? (narrow() ? 'phone' : wide() ? 'both' : 'mac'); return want === 'both' ? (have.length > 1 && !narrow() ? 'both' : have[0]) : have.includes(want) ? want : have[0]; };
  const hasWas = (d) => devsOf(d).some((v) => shot(d.key, 'was', v));
  const DEV = { mac: 'Mac', phone: 'iPhone' };
  function designRow(d) {
    const s = dState(d); const pic = shot(d.key, 'now', 'mac') ?? shot(d.key, 'now', 'phone');
    const tail = { waits: waitsFor(d.age), working: 'в работе', nopics: 'без экранов', approved: 'утверждено', rejected: 'на доработке', merged: `влито ${d.age} назад` }[s];
    return `<li data-key="d${d.key}"><button type="button" class="row drow" data-act="open-d" data-arg="${d.key}"${ui.dSel === d.key ? ' aria-current="true"' : ''}><span class="thumb" aria-hidden="true">${pic ?? icon('designs')}</span><span class="row-t">${esc(d.title)}</span><span class="row-m">#${d.issue} · ${tail}${d.screens.length > 1 ? ` · ${d.screens.length} экрана` : ''}</span></button></li>`;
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
    return html || `<p class="none">Ничего не найдено по запросу «${esc(ui.query)}».</p>`;
  }
  function designList() {
    if (loadingScene()) return `<div class="list-h"><h2>Дизайн</h2></div>${sk(6, 'sk-rows thumbs')}`;
    return `<div class="list-h"><h2>Дизайн</h2><p class="num">${waiting().length ? `${waiting().length} ждут вас` : 'Ничего не ждёт'}</p></div>
      <label class="find">${icon('search')}<span class="vh">Найти дизайн</span><input type="search" placeholder="Найти дизайн" data-in="find" value="${esc(ui.query)}" autocomplete="off"><kbd aria-hidden="true">/</kbd></label>
      <div class="groups">${designGroups()}</div>`;
  }
  const fig = (d, dev, when) => {
    const now = shot(d.key, 'now', dev); const was = shot(d.key, 'was', dev);
    const layers = when === 'flip' ? `<div class="ly now">${now}</div>${was ? `<div class="ly was">${was}</div>` : ''}` : `<div class="ly on">${when === 'was' ? was : now}</div>`;
    const cap = when === 'flip' ? (was ? '<span class="cap-now">Стало</span><span class="cap-was">Было</span>' : 'Стало') : when === 'was' ? 'Было' : 'Стало';
    return `<figure class="fig ${dev}"><div class="pic"${when === 'flip' && was ? ' data-hold' : ''}>${layers}</div><figcaption><strong>${cap}</strong> · ${DEV[dev]}</figcaption></figure>`;
  };
  const keysHelp = (was) => `<dl class="keys">${[was ? ['B', 'было и стало; можно зажать картинку'] : null, ['Z', 'крупно, только картинка'], ['A', 'к кнопке «Утвердить»'], ['R', 'отклонить'], ['C', 'комментарий'], ['Shift →', 'следующий дизайн'], ['/', 'найти дизайн'], ['Esc', 'закрыть']].filter(Boolean).map(([k, t]) => `<div><dt>${k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</dt><dd>${t}</dd></div>`).join('')}</dl>`;
  function stage(d) {
    const s = dState(d);
    if (!devsOf(d).length) {
      const asked = ui.asked.has(d.key);
      return `<div class="dv-none">${notice('Команда не приложила экраны', asked ? 'Вы попросили экраны. Дизайнер приложит их к задаче, и дизайн появится в «Ждут вас».' : 'Решить можно по описанию в задаче или попросить экраны.', asked ? `<span class="okline">${icon('check')}Просьба отправлена дизайнеру</span>` : `${btn('ask-screens', 'Попросить экраны', { arg: d.key, kind: 'main' })}${btn('open-task', 'Открыть задачу', { arg: d.issue })}`)}</div>`;
    }
    const dev = devOf(d); const was = hasWas(d);
    const mode = was ? ui.mode : 'now';
    const figs = mode === 'side' && !narrow()
      ? (dev === 'both' ? ['mac'] : [dev]).flatMap((v) => [shot(d.key, 'was', v) ? fig(d, v, 'was') : '', fig(d, v, 'now')]).join('')
      : (dev === 'both' ? ['mac', 'phone'] : [dev]).map((v) => fig(d, v, 'flip')).join('');
    const shape = mode === 'side' && !narrow() ? `side-${dev === 'both' ? 'mac' : dev}` : dev;
    return `<div class="dv-tools">${was ? seg('mode', [['was', 'Было'], ['now', 'Стало'], ...(narrow() ? [] : [['side', 'Рядом']])], mode === 'side' && narrow() ? 'now' : mode, 'Сравнение') : `<p class="newscreen">${s === 'working' ? 'Новый экран в работе' : 'Новый экран'} — сравнивать не с чем</p>`}
      <span class="push"></span>${devsOf(d).length > 1 ? seg('dev', [['mac', 'Mac', 'mac'], ['phone', 'iPhone', 'phone'], ...(wide() && mode !== 'side' ? [['both', 'Оба']] : [])], mode === 'side' && dev === 'both' ? 'mac' : dev, 'Устройство') : `<p class="newscreen">Только ${DEV[dev]}</p>`}
      ${narrow() ? '' : `<button type="button" class="btn icon" data-act="keys" aria-expanded="${ui.keys}" aria-label="Клавиши" title="Клавиши (?)">${icon('help')}</button>${ui.keys ? keysHelp(was) : ''}<button type="button" class="btn icon" data-act="zoom" aria-pressed="${ui.zoom}" aria-label="${ui.zoom ? 'Вернуть список' : 'Крупно, без списка'}" title="${ui.zoom ? 'Вернуть список (Z)' : 'Крупно (Z)'}">${icon(ui.zoom ? 'close' : 'zoom')}</button>`}</div>
      <div class="dv-stage ${shape}" data-mode="${mode === 'was' ? 'was' : 'now'}"${narrow() && dev === 'mac' ? ' data-scroll-x' : ''}>${figs}</div>`;
  }
  function designBar(d) {
    const s = dState(d); const q = questions.find((x) => x.design === d.key);
    if (ui.form) {
      const rej = ui.form.kind === 'reject';
      return `<form class="note" data-form="${ui.form.kind}"><label for="b-note">${rej ? 'Что переделать' : `Комментарий к экрану «${esc(d.screens[0] ?? d.title)}»`}</label>
        <textarea id="b-note" rows="2" data-in="note" ${rej ? 'required' : ''} placeholder="${rej ? 'Например: итог перекрывает последний товар' : 'Заметка для команды, решение остаётся за вами'}">${esc(ui.form.text)}</textarea>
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
      return `<div class="scroll">${notice(any ? 'Все дизайны просмотрены' : 'Ничего не ждёт вашего решения', any ? 'Команда получила ваши ответы. Остальные дизайны — в списке: в работе, утверждённые и влитые.' : 'Дизайны в работе и уже влитые — в списке.', btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' }), any ? icon('check', 'mark draw') : '')}</div>`;
    }
    const s = dState(d); const notes = [...d.comments, ...(ui.notes[d.key] ?? [])]; const advised = questions.find((x) => x.design === d.key) ?? {};
    const pos = waiting().findIndex((x) => x.key === d.key);
    const kick = [`#${d.issue}`, s === 'waits' ? waitsFor(d.age) : { working: 'в работе', nopics: 'без экранов', approved: 'утверждено', rejected: 'на доработке', merged: 'влито' }[s], d.screens.length ? `${d.screens.length > 1 ? 'экраны' : 'экран'}: ${d.screens.join(', ')}` : null].filter(Boolean);
    return `<div class="scroll dv-scroll"><article class="dv${devsOf(d).length ? '' : ' bare'}" data-enter>
      <button type="button" class="back" data-act="back">${icon('left')}<span>Дизайн</span>${pos >= 0 ? `<span class="num">${pos + 1} из ${waiting().length}</span>` : ''}</button>
      <header class="dv-h"><p class="kicker">${(narrow() ? kick.slice(0, 2) : kick).map(esc).join(' · ')}</p><h1 tabindex="-1">${esc(d.title)}</h1></header>
      ${stage(d)}
      <div class="dv-info">${narrow() && s === 'waits' && !ui.answered.has(d.issue) ? `<p class="advice">${icon('advice')}<span><strong>Команда советует.</strong> ${esc(advised.advice ?? 'Утвердить.')}${advised.cost ? ` Если утвердите: ${esc(lower(advised.cost))}.` : ''}</span></p>` : ''}<section><h2>Зачем</h2><p>${esc(d.why)}</p></section>
        ${d.changes.length ? `<section><h2>Что изменилось</h2><ol>${d.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ol></section>` : ''}
        ${notes.length ? `<section><h2>Заметки</h2><ul class="notes">${notes.map((n) => `<li><strong>${esc(n.who)}.</strong> ${esc(n.text)}</li>`).join('')}</ul></section>` : ''}</div>
    </article></div><footer class="act" data-bar>${designBar(d)}</footer>`;
  }

  // ---------- painting ----------
  function listHtml() {
    if (cur.screen === 'chat') return `<div class="rail">${railWaits()}<div class="rail-work">${railWork()}</div></div>`;
    if (cur.screen === 'board') return loadingScene() ? `<div class="rail">${sk(4, 'sk-rows')}</div>` : `<div class="rail now">${nowBlock()}</div>`;
    if (cur.screen === 'designs') return designList();
    return inboxList();
  }
  function paneHtml() {
    if (cur.scene === 'error' && !ui.reloading && cur.screen !== 'chat') return `<div class="scroll">${errorState()}</div>`;
    if (cur.screen === 'chat') return chatPane();
    if (cur.screen === 'board') return boardPane();
    if (cur.screen === 'designs') {
      if (loadingScene()) return `<div class="scroll"><div class="dv">${sk(1, 'sk-title')}${sk(1, 'sk-stage')}</div></div>`;
      return cur.scene === 'empty' ? `<div class="scroll">${notice('Дизайнов пока нет', 'Они появятся, когда команда приложит экраны к задаче.', btn('nav', 'К доске', { arg: 'board', kind: 'main', ic: 'right' }))}</div>` : viewer();
    }
    if (loadingScene()) return `<div class="scroll"><div class="q">${sk(1, 'sk-title')}${sk(4, 'sk-text')}</div></div>`;
    if (cur.screen === 'home') return digest();
    const q = qOf(ui.sel);
    return q ? question(q) : digest();
  }
  /** Which layout the body takes: `solo` drops the list column when there is nothing to list. */
  function layout() {
    const inbox = cur.screen === 'home' || cur.screen === 'questions';
    const noList = cur.screen === 'home' || (cur.scene === 'error' && cur.screen !== 'chat') || (cur.scene === 'empty' && cur.screen !== 'chat') || (inbox && !loadingScene() && !rows().length) || (cur.screen === 'board' && narrow());
    app.dataset.screen = cur.screen; app.dataset.theme = cur.theme; app.dataset.motion = cur.motion; app.dataset.scene = cur.scene;
    app.dataset.view = (cur.screen === 'questions' && !ui.qOpen) || (cur.screen === 'designs' && !ui.dOpen) ? 'list' : 'pane';
    app.toggleAttribute('data-solo', noList); app.toggleAttribute('data-deep', deep() && !noList); app.toggleAttribute('data-zoom', ui.zoom && cur.screen === 'designs' && !narrow());
    list.setAttribute('aria-label', cur.screen === 'chat' ? 'Коротко о проекте' : cur.screen === 'board' ? 'Команда сейчас' : cur.screen === 'designs' ? 'Список дизайнов' : 'Ждут вас');
    body.setAttribute('aria-busy', String(loadingScene()));
  }
  function paintToast() {
    const p = ui.pending;
    const shown = p && !pane.querySelector(`[data-receipt="${p.id}"]`) && !pane.querySelector('.card [data-act="undo"]');
    const html = shown ? `<div class="toast-in"><p>${icon('check')}<span><span class="t-long">Ответ на </span><span class="num">#${p.id}</span> записан</span></p>${btn('undo', 'Отменить', { ic: 'undo' })}<i class="drain" style="--el:${Date.now() - p.at}ms"></i></div>` : '';
    if (Boolean(html) !== Boolean(toast.firstChild) || !shown) toast.innerHTML = html;
  }
  /** Repaints everything and keeps what the hand holds: focus, typed text, scroll. `how` names the pane's entrance. */
  function paint(how, focusSel) {
    const active = root.activeElement;
    const keep = active && app.contains(active) ? { act: active.dataset.act, arg: active.dataset.arg, id: active.id, at: active.selectionStart } : null;
    const scrolls = how ? [] : [...pane.querySelectorAll('.scroll')].map((s) => s.scrollTop);
    if (cur.screen === 'questions' && !loadingScene() && cur.scene === 'normal' && !rows().some((q) => q.id === ui.sel)) ui.sel = left()[0]?.id ?? rows()[0]?.id ?? null;
    layout(); paintTop();
    list.innerHTML = listHtml();
    side.innerHTML = cur.screen === 'chat' ? `<div class="rail">${railWork()}</div>` : '';
    pane.innerHTML = paneHtml();
    pane.querySelectorAll('.scroll').forEach((s, i) => { if (scrolls[i]) s.scrollTop = scrolls[i]; });
    if (cur.screen === 'chat') { toEnd(); grow(); tick(); }
    if (how) anim(pane.querySelector('[data-enter]'), ...ENTER[how]);
    paintToast();
    const target = focusSel ? app.querySelector(focusSel) : keep?.id ? root.getElementById(keep.id) : keep?.act ? app.querySelector(`[data-act="${keep.act}"]${keep.arg != null ? `[data-arg="${CSS.escape(keep.arg)}"]` : ''}`) : null;
    if (target) { target.focus({ preventScroll: !focusSel }); if (keep?.at != null && target.setSelectionRange && !focusSel) target.setSelectionRange(keep.at, keep.at); }
  }
  const toEnd = () => { const t = pane.querySelector('.thread'); if (t) t.scrollTop = t.scrollHeight; };
  const grow = () => { const f = pane.querySelector('#b-msg'); if (f) { f.style.height = 'auto'; f.style.height = `${Math.min(f.scrollHeight, 168)}px`; } };

  // ---------- actions ----------
  function go(screen, how = 'swap', focusSel) {
    const changed = screen !== cur.screen;
    if (changed && screen !== 'questions') ui.qOpen = false;
    if (changed && screen !== 'designs') ui.dOpen = false;
    cur.screen = screen; ui.zoom = false; ui.keys = false; ui.form = null;
    paint(how, focusSel);
    if (changed) cur.onNavigate?.(screen);
  }
  function commit() { if (ui.pending) { clearTimeout(ui.pending.timer); timers.delete(ui.pending.timer); ui.pending = null; } }
  function answer(id, text) {
    commit(); ui.answered.set(id, text);
    ui.pending = { id, at: Date.now(), timer: later(() => { ui.pending = null; paint(); }, UNDO_MS) };
    say(`Ответ на #${id} записан: ${text}. Отменить можно в течение пяти секунд.`);
  }
  function undo() {
    const p = ui.pending; if (!p) return;
    commit(); ui.answered.delete(p.id); ui.gone.delete(p.id);
    const d = designs.find((x) => x.issue === p.id); if (d) delete ui.dState[d.key];
    say(`Ответ на #${p.id} отменён.`);
    if (cur.screen === 'designs' && d) { ui.dSel = d.key; paint('swap', '[data-approve]'); }
    else if (cur.screen === 'questions' || cur.screen === 'home') { ui.sel = p.id; ui.qOpen = true; settle(list, () => go('questions', 'swap', '.pane h1')); }
    else paint();
  }
  /** Leaves the answered item: its row goes, the list settles and the next one slides in. */
  function nextQuestion() {
    const from = ui.sel; const next = left()[0];
    const row = list.querySelector(`[data-key="q${from}"]`);
    const move = () => {
      settle(list, () => { ui.gone.add(from); ui.sel = next?.id ?? null; if (!next) ui.qOpen = false; if (next) paint('next', '.pane h1'); else go('home', 'next', '.pane h1'); });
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
  function openForm(kind) { const d = dOf(ui.dSel); if (!d || (kind === 'reject' && dState(d) !== 'waits')) return; ui.form = { kind, text: '' }; paint(undefined, '#b-note'); }

  // chat: the demo walks through the real states of a sent message
  let ticker = null;
  function tick() {
    clearInterval(ticker); timers.delete(ticker); ticker = null;
    if (ui.wait?.state !== 'working') return;
    const show = () => { const el = pane.querySelector('[data-elapsed]'); if (el) el.textContent = `${Math.round((Date.now() - ui.wait.since) / 1000)} с`; };
    ticker = setInterval(show, 1000); timers.add(ticker); show();
  }
  function paintThread(newest) {
    if (cur.screen !== 'chat') return;
    const keepDraft = pane.querySelector('#b-msg') === root.activeElement;
    paint(undefined, keepDraft ? '#b-msg' : undefined);
    if (newest) anim(pane.querySelector('.msg:last-child'), [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], 280);
    anim(pane.querySelector('.wake'), [{ opacity: 0 }, { opacity: 1 }], 200);
  }
  function waitStep(i) {
    const steps = cur.scene === 'error' ? chatWait.slice(0, 2) : chatWait;
    const mine = ui.msgs.findLast((m) => m.from === 'you');
    if (i >= steps.length) {
      if (cur.scene === 'error') ui.wait = { state: 'failed' };
      else { ui.wait = null; ui.msgs.push({ from: 'pm', at: TIME, took: `${Math.round(chatWait.reduce((a, w) => a + w.ms, 0) / 1000)} с`, text: chatReply }); }
      paintThread(cur.scene !== 'error'); return;
    }
    ui.wait = { ...steps[i], since: Date.now() }; if (i > 0 && mine) mine.sending = false;
    paintThread(i === 0);
    later(() => waitStep(i + 1), steps[i].ms);
  }
  function send(text) {
    const t = text.trim(); if (!t || (ui.wait && ui.wait.state !== 'failed')) return;
    if (cur.scene === 'empty') { cur.scene = 'normal'; ui.msgs = []; }
    ui.msgs.push({ from: 'you', at: TIME, text: t, sending: true }); ui.draft = '';
    waitStep(0);
  }

  const acts = {
    nav: (arg) => { ui.qOpen = false; ui.dOpen = false; go(arg, 'swap'); },
    'in-turn': () => { ui.sel = left()[0]?.id ?? null; ui.qOpen = true; go('questions', narrow() ? 'push' : 'next', '.pane h1'); },
    'open-q': (arg) => { const was = cur.screen; ui.sel = Number(arg); ui.qOpen = true; if (ui.gone.has(ui.sel)) ui.gone.delete(ui.sel); go('questions', narrow() ? 'push' : 'swap', was === 'questions' && !narrow() ? undefined : '.pane h1'); },
    back: () => { if (cur.screen === 'designs') { ui.dOpen = false; paint('pop', `[data-act="open-d"][data-arg="${ui.dSel}"]`); } else { const id = ui.sel; if (ui.answered.has(id)) ui.gone.add(id); ui.qOpen = false; paint('pop', `[data-act="open-q"][data-arg="${id}"]`); } },
    answer: (arg) => {
      const [id, text] = String(arg).split(':'); const q = qOf(id);
      const picked = q.options?.find((o) => o.id === (ui.picked[q.id] ?? q.options.find((x) => x.advised)?.id));
      answer(q.id, text ?? picked.label); paint(undefined, '[data-next]');
      anim(pane.querySelector('.receipt'), [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], 240);
    },
    undo, 'next-q': nextQuestion, 'next-d': () => nextDesign(1),
    talk: (arg) => { ui.draft = `По вопросу #${arg}: `; go('chat', 'swap', '#b-msg'); },
    'ask-task': (arg) => { ui.draft = `Что с задачей #${arg}?`; go('chat', 'swap', '#b-msg'); },
    'view-design': (arg) => { ui.dSel = arg; ui.dOpen = true; ui.mode = 'now'; go('designs', narrow() ? 'push' : 'swap', '.pane h1'); },
    'open-d': (arg) => { ui.dSel = arg; ui.dOpen = true; ui.mode = 'now'; ui.form = null; paint(narrow() ? 'push' : 'swap', narrow() ? '.pane h1' : undefined); },
    approve: (arg) => {
      approve(arg);
      if (cur.screen === 'designs') { settle(list, () => paint(undefined, '[data-next]')); anim(pane.querySelector('.receipt'), [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], 240); } else paint();
    },
    reject: () => openForm('reject'), comment: () => openForm('comment'),
    'form-cancel': () => { const k = ui.form?.kind; ui.form = null; paint(undefined, `[data-act="${k}"]`); },
    'ask-screens': (arg) => { ui.asked.add(arg); paint(); say('Просьба отправлена дизайнеру.'); },
    mode: setMode, dev: (arg) => { ui.dev = arg; paint(); },
    zoom: () => { ui.zoom = !ui.zoom; paint(undefined, '[data-act="zoom"]'); },
    keys: () => { ui.keys = !ui.keys; paint(undefined, '[data-act="keys"]'); },
    fold: (arg) => { const b = list.querySelector(`[data-act="fold"][data-arg="${arg}"]`); ui.fold[arg] = b.getAttribute('aria-expanded') !== 'true'; paint(); },
    'toggle-task': (arg) => { const id = Number(arg); ui.openTask = ui.openTask === id ? null : id; settle(pane, () => paint()); anim(pane.querySelector('.tasks .more-in'), [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], 200); },
    'open-task': (arg) => { ui.openTask = Number(arg); go('board', 'swap', `[data-act="toggle-task"][data-arg="${arg}"]`); },
    'toggle-run': (arg) => { const i = Number(arg); ui.openRun = ui.openRun === i ? null : i; paint(); anim(app.querySelector('.runs .more-in'), [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], 200); },
    'toggle-done': () => { ui.doneOpen = !ui.doneOpen; paint(); },
    'add-task': () => { ui.adding = true; paint(undefined, '#b-new'); },
    'add-cancel': () => { ui.adding = false; paint(undefined, '[data-act="add-task"]'); },
    prompt: (arg) => send(arg),
    'chat-retry': () => { ui.wait = null; const last = ui.msgs.findLast((m) => m.from === 'you'); if (ui.msgs.at(-1) !== last) { paint(undefined, '#b-msg'); return; } waitStep(1); pane.querySelector('#b-msg')?.focus(); },
    retry: () => { ui.reloading = true; paint(); later(() => { ui.reloading = false; paint('swap', '.pane h1'); }, 900); },
  };

  function onClick(e) {
    const t = e.target.closest('[data-act]'); if (!t || t.disabled || !app.contains(t)) return;
    acts[t.dataset.act]?.(t.dataset.arg);
  }
  function onSubmit(e) {
    e.preventDefault(); const kind = e.target.dataset.form;
    if (kind === 'chat') { send(ui.draft); return; }
    if (kind === 'add') {
      const v = e.target.querySelector('input').value.trim(); if (!v) return;
      const id = 234 + ui.added.length; ui.added.push({ id, title: v, lane: 'next', size: 'не оценена' }); ui.adding = false;
      paint(undefined, `[data-act="toggle-task"][data-arg="${id}"]`); anim(pane.querySelector(`[data-key="t${id}"]`), [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], 240); say(`Задача #${id} добавлена в «Дальше».`); return;
    }
    const d = dOf(ui.dSel); const text = ui.form.text.trim(); if (!text) return;
    if (kind === 'reject') { approve(d.key, `Отклонено: ${text}`); settle(list, () => paint(undefined, '[data-next]')); return; }
    (ui.notes[d.key] ??= []).push({ who: 'Вы', text }); ui.form = null; paint(undefined, '[data-act="comment"]'); say('Комментарий добавлен.');
  }
  function onInput(e) {
    const t = e.target; const kind = t.dataset.in;
    if (kind === 'draft') { ui.draft = t.value; grow(); const b = t.form.querySelector('[type=submit]'); b.disabled = !t.value.trim() || Boolean(ui.wait && ui.wait.state !== 'failed'); }
    else if (kind === 'note' && ui.form) { ui.form.text = t.value; t.form.querySelector('[type=submit]').disabled = !t.value.trim(); }
    else if (kind === 'find') { ui.query = t.value; list.querySelector('.groups').innerHTML = designGroups(); }
    else if (kind === 'pick') { ui.picked[t.dataset.arg] = t.value; }
  }
  const typing = (el) => el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'radio');
  function onKey(e) {
    const t = e.target;
    if (e.key === 'Tab' || e.key.startsWith('Arrow') || !typing(t)) app.dataset.kb = '';
    if (t.id === 'b-msg' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(ui.draft); return; }
    if (e.key === 'Escape') {
      if (ui.keys) { acts.keys(); } else if (ui.form) { acts['form-cancel'](); e.preventDefault(); } else if (ui.adding) { acts['add-cancel'](); } else if (ui.zoom) { acts.zoom(); } else if (deep()) { acts.back(); } else if (typing(t) && t.dataset.in === 'find' && ui.query) { ui.query = ''; paint(); }
      return;
    }
    if (typing(t) || e.metaKey || e.ctrlKey || e.altKey) return;
    // Arrow keys walk the rows of a list.
    const row = t.closest?.('.rows .row, .tasks .task, .runs .run');
    if (row && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const all = [...row.closest('.list, .pane, .side').querySelectorAll('.rows .row, .tasks .task, .runs .run')]; const to = all[all.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (to) { e.preventDefault(); to.focus(); } return;
    }
    if (cur.screen !== 'designs' || cur.scene !== 'normal') return;
    const k = e.key.toLowerCase();
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); nextDesign(e.key === 'ArrowRight' ? 1 : -1); }
    else if (k === 'b' || k === 'и') { setMode(ui.mode === 'was' ? 'now' : 'was'); }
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

  app.addEventListener('click', onClick); app.addEventListener('submit', onSubmit); app.addEventListener('input', onInput);
  app.addEventListener('keydown', onKey); app.addEventListener('pointerdown', onDown); app.addEventListener('pointerup', onUp); app.addEventListener('pointerleave', onUp); app.addEventListener('pointercancel', onUp);

  // Repaint when the width crosses a layout step, because the markup differs there.
  const step = () => (narrow() ? 0 : wide() ? 2 : 1);
  let lastStep = step();
  const watch = new ResizeObserver(() => { const s = step(); if (s !== lastStep) { lastStep = s; paint(); } });
  watch.observe(app);

  /** The error scene of the chat: the last message got no answer. */
  function scene() {
    ui = fresh();
    if (cur.scene === 'error') { ui.msgs = ui.msgs.slice(0, 3); ui.wait = { state: 'failed' }; }
    if (cur.scene !== 'normal') ui.dSel = null;
  }
  scene(); paint();

  return {
    set(patch) {
      const next = { ...cur, ...patch };
      const same = ['screen', 'theme', 'motion', 'scene'].every((k) => next[k] === cur[k]);
      const sceneChanged = next.scene !== cur.scene; const screenChanged = next.screen !== cur.screen;
      cur = next;
      if (same) return;
      if (sceneChanged) { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers.clear(); scene(); }
      if (screenChanged) { ui.zoom = false; ui.form = null; ui.qOpen = false; ui.dOpen = false; }
      paint(screenChanged ? 'swap' : undefined);
    },
    destroy() { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); watch.disconnect(); app.remove(); },
  };
}
