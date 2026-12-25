/** Direction C, «Табло»: the project is one live instrument. A strip with the sprint's time axis stays on top; tiled panes open under it. */
import { NOW, project, projects, team, questions, designs, tasks, runs, chat, chatPrompts, chatWait, chatReply, chatFail } from './content.js';
import { shot, SIZE } from './shots.js';

export const meta = { id: 'c', name: 'Табло', line: 'Весь проект на одном экране: шкала спринта вверху, под ней рабочие панели. Почти всё можно сделать с клавиатуры.' };

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, [one, few, many]) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const ago = (age) => (age === 'вчера' ? 'вчера' : `${age} назад`);
const TIME = NOW.split(', ')[1];
const id = (n) => `<span class="id">#${esc(n)}</span>`;
const kbd = (k) => `<kbd>${k}</kbd>`;
const UNDO_S = 5;

// Own icon set: 20 px grid, 1.5 px line, square ends.
const ICON = {
  home: 'M3 13a7 7 0 0 1 14 0M10 13l3.5-4.5M3 16.5h14', flag: 'M5 17.5V3h10.5l-2.5 4l2.5 4H5', chat: 'M3 4h14v10H9.5L5.5 17v-3H3z', board: 'M3 5h14M3 10h14M3 15h9',
  design: 'M3 4h9v8H3zM8 12v4h9V8h-5', search: 'M9 3a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM13.5 13.5L17 17', check: 'M4 10.5l4 4l8-9', x: 'M5 5l10 10M15 5L5 15',
  right: 'M4 10h12M11 5l5 5l-5 5', cr: 'M8 5l5 5l-5 5', cl: 'M12 5l-5 5l5 5', cd: 'M5 8l5 5l5-5', decision: 'M10 17v-6M10 11L5 6.5V3M10 11l5-4.5V3',
  action: 'M10 3a3 3 0 1 0 0 6a3 3 0 0 0 0-6zM4 17c0-3 2.5-5 6-5s6 2 6 5', release: 'M10 14V3M5.5 7.5L10 3l4.5 4.5M4 17h12',
  cifail: 'M4 4h12v12H4zM7.5 7.5l5 5M12.5 7.5l-5 5', ciok: 'M4 4h12v12H4zM7 10.5l2 2l4-5', mac: 'M3 4h14v9H3zM7 16.5h6M10 13v3.5', phone: 'M6 2.5h8v15H6zM9 15h2',
  both: 'M2 4h11v8H2zM5 15h5M13 8h5v9h-5z', undo: 'M4 8h8a4 4 0 0 1 0 8H8M7 5L4 8l3 3', send: 'M10 16V4M5 9l5-5l5 5', plus: 'M10 4v12M4 10h12', pen: 'M4 16l1-4l8-8l3 3l-8 8zM11 6l3 3',
  pause: 'M7 4v12M13 4v12', play: 'M6 4l10 6l-10 6z', more: 'M4 10h.5M10 10h.5M16 10h.5', marks: 'M10 2v4M10 14v4M2 10h4M14 10h4M10 8.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3z',
  side: 'M3 4h6v12H3zM11 4h6v12h-6z', eye: 'M2 10s3-5 8-5s8 5 8 5s-3 5-8 5s-8-5-8-5zM10 8a2 2 0 1 0 0 4a2 2 0 0 0 0-4z', retry: 'M16 10a6 6 0 1 1-2-4.5M14.5 2v4h-4',
  alert: 'M10 3l7.5 13h-15zM10 8v4M10 14v.5', ring: 'M10 5a5 5 0 1 0 0 10a5 5 0 0 0 0-10z', info: 'M10 3a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM10 9v5M10 6v.5',
};
const icon = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 20 20" aria-hidden="true"><path d="${ICON[n]}"/></svg>`;

const NAV = [['home', 'home', 'Сводка'], ['questions', 'flag', 'Ждут вас'], ['chat', 'chat', 'Чат'], ['board', 'board', 'Доска'], ['designs', 'design', 'Дизайн']];
const KIND = { decision: ['decision', 'Решение'], design: ['design', 'Дизайн'], action: ['action', 'Действие'], release: ['release', 'Выпуск'] };
const LANES = [['doing', 'В работе'], ['review', 'Ревью'], ['blocked', 'Блокеры'], ['next', 'Дальше'], ['done', 'Готово']];
const LANE = Object.fromEntries(LANES);
const D_GROUPS = [['waits', 'Ждут вас'], ['working', 'В работе'], ['approved', 'Утверждено'], ['merged', 'Влито']];
// The sprint axis: 22 December to 16 January, one tick a day. Positions are days from the start.
const AX = { days: 25, today: 3, demo: 10, goal: 24, weeks: [[6, '28 дек'], [13, '4 янв'], [20, '11 янв']] };
// Where each change sits in the picture (picture units), in the order of `changes`.
const MARKS = {
  cart: { mac: [[844, 150, 388, 330], [872, 404, 332, 50], [866, 244, 344, 28]], phone: [[0, 680, 390, 100], [190, 706, 180, 50]] },
  order: { mac: [[84, 238, 1072, 112], [44, 128, 520, 48]], phone: [[16, 184, 250, 300], [16, 114, 340, 36]] },
  card: { mac: [[48, 90, 660, 660], [754, 262, 206, 60]], phone: [[0, 57, 390, 390], [14, 554, 198, 60]] },
};

/** Light markdown: paragraphs, «- » lists and **bold**. The text is escaped first. */
function md(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/#(\d+)/g, '<span class="id">#$1</span>');
  return text.split(/\n\n+/).map((b) => (b.startsWith('- ') ? `<ul>${b.split('\n').map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>` : `<p>${inline(b)}</p>`)).join('');
}

export function mount(root, state) {
  let cur = { ...state };
  const app = document.createElement('div');
  app.className = 'app'; app.tabIndex = -1;
  app.innerHTML = `<header class="strip"></header><nav class="tabs" aria-label="Разделы"></nav>
    <main class="work"><section class="pane pane-l"></section><section class="pane pane-m"></section><aside class="pane pane-r"></aside></main>
    <footer class="keys"></footer><nav class="bar" aria-label="Разделы"></nav><div class="receipt-slot"></div><div class="over"></div><p class="vh live" aria-live="polite"></p>`;
  root.append(app);
  const $ = (s) => app.querySelector(s);
  const el = { strip: $('.strip'), tabs: $('.tabs'), work: $('.work'), l: $('.pane-l'), m: $('.pane-m'), r: $('.pane-r'), keys: $('.keys'), bar: $('.bar'), receipt: $('.receipt-slot'), over: $('.over'), live: $('.live') };
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const moving = () => cur.motion !== 'off';
  const bp = () => { const w = app.clientWidth; return w < 900 ? 'n' : w < 1500 ? 's' : w < 1700 ? 'm' : 'w'; };
  const narrow = () => bp() === 'n';
  let ui, lastBp = bp(), seen = {}, cache = {}, fxq = [], wantFocus = null, booted = false;
  const fx = (sel, cls) => fxq.push([sel, cls]);
  const say = (t) => { el.live.textContent = t; };

  // ---------- state ----------
  function reset() {
    const empty = cur.scene === 'empty';
    ui = {
      answers: {}, pending: null, opt: {}, qSel: questions[0].id, qOpen: false, qView: 'wait',
      dSel: designs[0].key, dMode: 'now', dDev: null, dMarks: true, dOpen: false, dInfo: false, dForm: null, dText: '', dNotes: {}, dAsked: {}, dFold: {}, dFind: '',
      thread: empty ? [] : chat.map((m, i) => ({ ...m, key: i })), wait: null, draft: '', seq: 100,
      bSel: null, taskOpen: null, runOpen: null, doneOpen: false, bView: 'tasks', paused: false, newTask: false, added: [],
      pal: null, sheet: false, retrying: false, sentNote: null, toEnd: true,
    };
    if (cur.scene === 'error') { ui.thread.push({ from: 'you', at: '14:31', text: chatPrompts[0], key: 99 }); ui.wait = { state: 'failed' }; }
  }
  const off = () => cur.scene === 'empty';
  const qList = () => (off() ? [] : questions);
  const waiting = () => qList().filter((q) => !ui.answers[q.id]);
  const shown = () => qList().filter((q) => !ui.answers[q.id]?.sent);
  const decided = () => qList().filter((q) => ui.answers[q.id]?.sent);
  const qById = (n) => questions.find((q) => q.id === Number(n));
  const dList = () => (off() ? [] : designs);
  const dByKey = (k) => designs.find((d) => d.key === k);
  const dGroup = (d) => (ui.answers[d.issue]?.verb === 'ok' ? 'approved' : d.state === 'waits' && !ui.answers[d.issue] ? 'waits' : d.state === 'merged' ? 'merged' : 'working');
  const dWaiting = () => dList().filter((d) => dGroup(d) === 'waits');
  const dVisible = () => { const f = ui.dFind.trim().toLowerCase(); return dList().filter((d) => !f || `${d.issue} ${d.title}`.toLowerCase().includes(f)); };
  const tList = () => (off() ? [] : tasks).concat(ui.added);
  const tById = (n) => tList().find((t) => t.id === Number(n));
  const liveTeam = () => (off() || ui.paused ? [] : team.filter((t) => t.live));
  const busy = () => ui.wait && ui.wait.state !== 'failed';

  // ---------- shared pieces ----------
  const btn = (act, label, o = {}) => `<button type="button" class="btn ${o.cls ?? ''}" data-act="${act}" ${o.arg !== undefined ? `data-arg="${esc(o.arg)}"` : ''} ${o.f ? `data-f="${o.f}"` : ''} ${o.off ? 'disabled' : ''} ${o.aria ? `aria-label="${esc(o.aria)}"` : ''}>${o.icon ? icon(o.icon) : ''}<span>${label}</span>${o.key ? kbd(o.key) : ''}</button>`;
  const lamp = (on, label) => `<i class="lamp ${on ? 'on' : ''}" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}></i>`;
  const meter = (done, total) => `<span class="meter" role="img" aria-label="Готово ${done} из ${total}">${Array.from({ length: total }, (_, i) => `<i class="${i < done ? 'on' : ''}" style="--i:${i}"></i>`).join('')}</span>`;
  const head = (title, extra = '', tag = 'h2') => `<header class="ph"><${tag} class="ph-t">${title}</${tag}>${extra}</header>`;
  const sk = (n, cls = '') => `<div class="sk-list ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<div class="sk-row"><i class="sk" style="width:${[62, 84, 48, 73, 56, 90][i % 6]}%"></i><i class="sk sk-s" style="width:${[30, 22, 38, 26, 34, 20][i % 6]}%"></i></div>`).join('')}</div>`;
  const loadingNote = (what) => `<p class="vh" role="status">Загружаем ${what}…</p>`;
  /** A full-pane state: what happened, what to do, and something useful beside it. */
  const stateView = (ic, title, text, actions, aside = '') => `<div class="state"><div class="state-m">${icon(ic, 'state-i')}<h2 class="state-t" tabindex="-1">${title}</h2><p class="state-p">${text}</p><div class="row">${actions}</div></div>${aside ? `<div class="state-a">${aside}</div>` : ''}</div>`;
  const askAside = () => `<h3 class="sub">Спросить PM</h3><ul class="rows">${chatPrompts.map((p) => `<li><button type="button" class="rw" data-act="ask" data-arg="${esc(p)}">${icon('chat')}<span class="rw-t">${esc(p)}</span>${icon('cr', 'dim')}</button></li>`).join('')}</ul>`;
  const staleAside = () => `<h3 class="sub">Что известно</h3><dl class="read"><div><dt>Последнее чтение</dt><dd>${esc(NOW)}</dd></div><div><dt>Раннер</dt><dd>${esc(project.runner)}</dd></div><div><dt>Лента вверху</dt><dd>показывает данные на ${TIME}</dd></div></dl>`;
  const errorView = (what) => stateView('alert', `Не удалось загрузить ${what}`, ui.retrying ? 'Пробуем ещё раз…' : 'GitHub или консоль не ответили. Ничего не потеряно: попробуйте ещё раз.', btn('retry', 'Повторить', { cls: 'main', icon: 'retry', off: ui.retrying, f: 'retry' }), staleAside());

  // ---------- strip: the whole project in one line ----------
  function strip() {
    const load = cur.scene === 'loading', n = waiting().length, lv = liveTeam();
    const pct = (d) => `${(d / AX.days) * 100}%`;
    const teamText = off() ? 'Команда свободна' : ui.paused ? 'Команда на паузе' : `${lv.length} из ${team.length} в работе`;
    const done = off() ? 0 : project.done, R = narrow() ? 'div' : 'button';
    const axis = `<button type="button" class="axis" data-act="nav" data-arg="home" aria-label="${esc(project.sprint)}: сегодня 25 декабря, демо ${esc(project.demo)} (${esc(project.demoIn)}), цель до 15 января. Открыть сводку">
        <span class="ax-line"><i class="ax-past" style="width:${pct(AX.today)}"></i></span>
        ${AX.weeks.map(([d, t]) => `<span class="ax-wk" style="left:${pct(d)}"><i></i><b>${t}</b></span>`).join('')}
        <span class="ax-ev ax-now" style="left:${pct(AX.today)}"><b>сегодня</b><i></i></span>
        <span class="ax-ev ax-demo" style="left:${pct(AX.demo)}"><b>демо ${esc(project.demo)}<span class="ax-x"> · ${esc(project.demoIn)}</span></b><i></i></span>
        <span class="ax-ev ax-goal" style="left:${pct(AX.goal)}"><b>цель</b><i></i></span><span class="ax-end">15 янв</span></button>`;
    return `<div class="st-l"><button type="button" class="proj" data-act="nav" data-arg="home" aria-label="Проект ${esc(project.name)}: открыть сводку"><b>${esc(project.name)}</b></button>
        <p class="goal" title="${esc(project.goal)}"><span class="vh">Цель: </span>${load ? '<i class="sk" style="width:70%"></i>' : esc(project.goal)}</p></div>
      <div class="st-m">${load ? '<i class="sk sk-axis"></i>' : axis}</div>
      <div class="st-r">${load ? '<i class="sk" style="width:80%"></i><i class="sk sk-s" style="width:60%"></i>' : `
        <${R} class="st-row" ${narrow() ? '' : `type="button" data-act="nav" data-arg="board" aria-label="${off() ? 'Спринт не начат' : `${esc(project.sprint)}: готово ${done} из ${project.total}`}. Открыть доску"`}><span class="st-k">${off() ? 'Спринт не начат' : esc(project.sprint)}</span>${meter(done, project.total)}<span class="st-v num"><span data-tick="done">${done}</span>/${project.total}</span></${R}>
        <${R} class="st-row" ${narrow() ? '' : `type="button" data-act="team" aria-label="${esc(teamText)}. Открыть команду"`}><span class="lamps">${team.map((t) => lamp(lv.includes(t))).join('')}</span><span class="st-who">${esc(teamText)}</span></${R}>`}</div>
      <button type="button" class="st-wait ${n ? '' : 'zero'}" data-act="nav" data-arg="questions" aria-label="Ждут вас: ${n}">${icon('flag')}<span class="num" data-tick="wait">${n}</span></button>`;
  }
  function tabs() {
    const n = waiting().length;
    return `<ul class="tab-l">${NAV.map(([s, ic, label], i) => `<li><button type="button" class="tab" data-act="nav" data-arg="${s}" ${cur.screen === s ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span>${s === 'questions' && n ? `<b class="cnt num" data-tick="tabwait">${n}</b>` : ''}${kbd(i + 1)}</button></li>`).join('')}</ul>
      <span class="push"></span>${cur.scene === 'error' ? `<span class="stale">${icon('alert')}Показано на ${TIME}: обновить не удалось</span>` : ''}
      <button type="button" class="find" data-act="pal" data-f="pal-open">${icon('search')}<span>Найти или выполнить</span>${kbd('⌘K')}</button>`;
  }
  function bar() {
    const n = waiting().length;
    const items = NAV.slice(1).map(([s, ic, label]) => `<button type="button" class="bt" data-act="nav" data-arg="${s}" ${cur.screen === s ? 'aria-current="page"' : ''}><span class="bt-i">${icon(ic)}${s === 'questions' && n ? `<b class="cnt num">${n}</b>` : ''}</span><span>${label}</span></button>`);
    return `${items.join('')}<button type="button" class="bt" data-act="sheet" ${cur.screen === 'home' ? 'aria-current="page"' : ''} aria-haspopup="dialog"><span class="bt-i">${icon('more')}</span><span>Ещё</span></button>`;
  }

  // ---------- home: the instrument opened up; it counts what waits, it does not list it ----------
  function home() {
    if (cur.scene === 'loading') return { l: head('Команда сейчас') + sk(4) + loadingNote('сводку'), m: head(esc(project.sprint), '', 'h1') + sk(6, 'wide'), r: head('Показания') + sk(5) };
    if (cur.scene === 'error') return { m: errorView('сводку') };
    if (off()) return { m: stateView('ring', 'Проект готов, работы пока нет', 'Когда команда начнёт спринт, здесь появятся её задачи, вопросы к вам и расходы.', btn('newtask', 'Новая задача', { cls: 'main', icon: 'plus' }) + btn('nav', 'Написать PM', { arg: 'chat', icon: 'chat' }), askAside()) };
    const n = waiting().length, lv = liveTeam();
    const kinds = Object.entries(KIND).map(([k, [ic, label]]) => [waiting().filter((q) => q.kind === k).length, ic, label]).filter(([c]) => c);
    const now = `${head('Команда сейчас', `<span class="ph-n">${lv.length} из ${team.length} в работе</span>`)}<ul class="rows">${team.map((t) => `<li><button type="button" class="rw" data-act="team">${lamp(lv.includes(t), lv.includes(t) ? 'работает' : 'не работает')}<span class="rw-k">${esc(t.role)}</span><span class="rw-t">${esc(ui.paused ? 'На паузе' : t.doing)}</span></button></li>`).join('')}</ul>
      <h3 class="sub">Последние задания</h3>${runRows(false)}`;
    const stop = tList().filter((t) => t.lane === 'blocked' || t.ci === 'fail');
    const lanes = LANES.map(([k, label]) => `<button type="button" class="cell" data-act="lane" data-arg="${k}"><b class="num">${k === 'done' ? project.done : tList().filter((t) => t.lane === k).length}</b><span>${label}</span></button>`).join('');
    const mid = `${head(`${esc(project.sprint)}: готово ${project.done} из ${project.total}`, '', 'h1')}
      <div class="wait-line ${n ? '' : 'zero'}"><span class="big num" data-tick="homewait">${n}</span><div class="wl-t"><b>${n ? `${plural(n, ['вопрос ждёт', 'вопроса ждут', 'вопросов ждут'])} вашего решения` : 'Ничего не ждёт вашего решения'}</b>
        <span>${n ? kinds.map(([c, ic, label]) => `<span class="kind">${icon(ic)}${label}: ${c}</span>`).join('') : 'Команда работает без вопросов.'}</span></div>
        ${n ? btn('turn', `Ответить по очереди · ${n}`, { cls: 'main', key: 'Enter', f: 'turn' }) : btn('nav', 'К доске', { arg: 'board' })}</div>
      <h3 class="sub">Задачи спринта</h3><div class="cells">${lanes}</div>
      <h3 class="sub">Что стоит · ${stop.length}</h3><ul class="rows">${stop.map((t) => taskLine(t)).join('')}</ul>${askAside()}`;
    const pctLimit = parseInt(project.limit, 10);
    const right = `${head('Показания')}<dl class="read">
        <div><dt>Демо</dt><dd><b>${esc(project.demo)}</b> ${esc(project.demoIn)}</dd></div><div><dt>Цель</dt><dd>${esc(project.goal)}</dd></div>
        <div><dt>CI</dt><dd class="bad">${icon('cifail')}${esc(project.ci)}</dd></div><div><dt>Раннер</dt><dd>${lamp(true)}${esc(project.runner)}</dd></div>
        <div><dt>Лимит</dt><dd>${esc(project.limit)}<span class="gauge" role="img" aria-label="Лимит: ${pctLimit} из 100"><i style="--v:${pctLimit / 100}"></i></span></dd></div>
        <div><dt>Расход</dt><dd>${esc(project.cost)}</dd></div></dl>
      <h3 class="sub">Проекты</h3><ul class="rows">${projects.map((p) => `<li><div class="rw still two">${lamp(p.name === project.name && lv.length > 0)}<span class="rw-k">${esc(p.name)}</span><span class="rw-t">${esc(p.name === project.name && ui.paused ? 'На паузе' : p.state)}</span><span class="rw-e">${esc(p.line)}</span></div></li>`).join('')}</ul>`;
    return narrow() ? { m: mid + now + right } : { l: now, m: mid, r: right };
  }
  const taskLine = (t) => `<li><button type="button" class="rw" data-act="task" data-arg="${t.id}">${icon(t.ci === 'fail' ? 'cifail' : 'flag', t.ci === 'fail' ? 'bad' : 'acc')}${id(t.id)}<span class="rw-t">${esc(t.title)}</span><span class="rw-e">${esc(t.note ?? '')}</span>${icon('cr', 'dim')}</button></li>`;

  // ---------- questions ----------
  function questionsView() {
    if (cur.scene === 'loading') return { l: head('Ждут вас', '', 'h1') + sk(6) + loadingNote('вопросы'), m: sk(5, 'wide pad'), r: head('По вопросу') + sk(3) };
    if (cur.scene === 'error') return { m: errorView('вопросы') };
    if (off()) return { m: stateView('check', 'Ничего не ждёт вашего решения', 'Команда работает без вопросов. Новые появятся здесь и в счётчике на ленте вверху.', btn('nav', 'К доске', { arg: 'board', cls: 'main' }) + btn('nav', 'Написать PM', { arg: 'chat', icon: 'chat' }), askAside()) };
    const list = ui.qView === 'done' ? decided() : shown(), n = waiting().length;
    const q = list.find((x) => x.id === ui.qSel) ?? list[0];
    const row = (x) => { const a = ui.answers[x.id]; const [ic, label] = KIND[x.kind];
      return `<li><button type="button" class="qr ${a ? 'answered' : ''}" data-act="qsel" data-arg="${x.id}" ${q && x.id === q.id ? 'aria-current="true"' : ''}>${icon(a ? 'check' : ic, a ? 'acc' : '')}<span class="qr-t">${esc(x.title)}</span>
        <span class="qr-m">${id(x.id)}<span>${a ? esc(a.label) : `${label} · ${ago(x.age)}`}</span>${!a && x.blocks ? `<span class="hold">держит ${x.blocks} ${plural(x.blocks, ['задачу', 'задачи', 'задач'])}</span>` : ''}</span></button></li>`; };
    const l = `${head('Ждут вас', '', 'h1')}<div class="l-top">${narrow() ? btn('turn', `Ответить по очереди · ${n}`, { cls: 'main wide', off: !n, f: 'turn' }) : ''}
        <div class="seg" role="group" aria-label="Вид">${[['wait', `Ждут · ${n}`], ['done', `Решено · ${decided().length}`]].map(([v, t]) => `<button type="button" data-act="qview" data-arg="${v}" aria-pressed="${ui.qView === v}">${t}</button>`).join('')}</div></div>
      ${list.length ? `<ul class="qlist" data-s="ql">${list.map(row).join('')}</ul>` : `<p class="quiet">${ui.qView === 'done' ? 'Здесь появятся ваши решения.' : 'Все вопросы разобраны.'}</p>`}`;
    if (!q) return { l, m: stateView('check', ui.qView === 'done' ? 'Решений пока нет' : 'Все вопросы разобраны', ui.qView === 'done' ? 'Ответьте на вопрос, и он появится здесь вместе с вашим ответом.' : 'Команда получила ответы и продолжает работу.', ui.qView === 'done' ? btn('qview', 'К вопросам', { arg: 'wait', cls: 'main' }) : btn('nav', 'К доске', { arg: 'board', cls: 'main' })), show: ui.qOpen ? 'm' : 'l' };
    const a = ui.answers[q.id], [ic, label] = KIND[q.kind], chosen = ui.opt[q.id], pos = list.indexOf(q) + 1;
    const d = q.design && dByKey(q.design);
    const opts = q.options ? `<fieldset class="opts" ${a ? 'disabled' : ''}><legend class="vh">Варианты ответа</legend>${q.options.map((o) => `<label class="opt ${chosen === o.id ? 'on' : ''}"><input type="radio" name="o${q.id}" value="${o.id}" data-chg="opt" data-f="opt-${o.id}" ${chosen === o.id ? 'checked' : ''}><i class="radio" aria-hidden="true"></i>
        <span class="opt-b"><b>${esc(o.label)}</b><span>${esc(o.note)}</span></span>${o.advised ? `<span class="adv">${icon('check')}Совет команды</span>` : ''}${kbd(o.id.toUpperCase())}</label>`).join('')}</fieldset>` : '';
    const acts = a ? `<p class="done-line">${icon('check', 'acc')}<span>Ваш ответ: <b>${esc(a.label)}</b>${a.sent ? '' : '. Ещё не отправлен.'}</span></p>`
      : q.kind === 'decision' ? btn('answer', 'Ответить', { cls: 'main', off: !chosen, key: 'Enter', f: 'answer' }) + btn('advised', narrow() ? 'По совету' : 'Как советует команда', { f: 'advised' })
      : q.kind === 'design' ? btn('qdesign', 'Смотреть дизайн', { cls: 'main', icon: 'design', key: 'Enter', f: 'answer' })
      : q.kind === 'action' ? btn('done', 'Сделано', { cls: 'main', icon: 'check', key: 'Enter', f: 'answer' })
      : btn('yes', 'Выпускать', { cls: 'main', icon: 'release', key: 'Enter', f: 'answer' }) + btn('no', 'Не выпускать');
    const facts = `<dl class="read">${q.advice ? `<div><dt>Совет команды</dt><dd>${esc(q.advice)}</dd></div>` : ''}${q.cost ? `<div><dt>Цена</dt><dd>${esc(q.cost)}</dd></div>` : ''}
      <div><dt>Держит</dt><dd>${q.blocks ? `${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])} спринта` : 'Ничего не держит'}</dd></div><div><dt>Задан</dt><dd>${ago(q.age)}</dd></div></dl>
      ${tById(q.id) ? `<ul class="rows"><li><button type="button" class="rw" data-act="task" data-arg="${q.id}">${icon('board')}<span class="rw-t">Задача на доске</span>${icon('cr', 'dim')}</button></li></ul>` : ''}
      <div class="row pad">${btn('askq', 'Обсудить с PM', { icon: 'chat', arg: q.id })}</div>`;
    const m = `${narrow() ? `<div class="back">${btn('qback', 'Ждут вас', { icon: 'cl', cls: 'ghost' })}<span class="num">${pos} из ${list.length}</span></div>` : ''}
      <article class="q" data-s="qd"><p class="q-k"><span class="kind">${icon(ic)}${label}</span>${q.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}${id(q.id)}<span class="num dim">${pos} из ${list.length}</span></p>
        <h2 class="q-t ${q.title.length > 90 ? 'long' : ''}" tabindex="-1" data-f="q-title">${esc(q.title)}</h2><p class="q-b">${esc(q.body)}</p>
        ${d && shot(d.key, 'now', 'mac') ? `<button type="button" class="q-pic" data-act="qdesign" aria-label="Смотреть дизайн: ${esc(d.title)}">${shot(d.key, 'now', 'mac')}</button>` : ''}
        ${opts}${narrow() ? facts : ''}<div class="row q-acts">${acts}</div></article>`;
    return { l, m, r: narrow() ? '' : head('По вопросу') + facts, show: ui.qOpen ? 'm' : 'l' };
  }

  // ---------- chat ----------
  function chatView() {
    const load = cur.scene === 'loading';
    const wq = waiting().slice(0, 3), doing = tList().filter((t) => t.lane === 'doing');
    const l = `${head('Ждут вашего решения')}${load ? sk(3) : wq.length ? `<ul class="rows">${wq.map((q) => `<li><button type="button" class="rw two" data-act="qopen" data-arg="${q.id}">${icon(KIND[q.kind][0])}<span class="rw-t">${esc(q.title)}</span>${icon('cr', 'dim')}</button></li>`).join('')}</ul>
      <div class="row pad">${btn('nav', `Все вопросы: ${waiting().length}`, { arg: 'questions' })}</div>` : '<p class="quiet">Ничего не ждёт вашего решения.</p>'}`;
    const r = `${head('В работе')}${load ? sk(3) : doing.length ? `<ul class="rows">${doing.map((t) => `<li><button type="button" class="rw two" data-act="task" data-arg="${t.id}">${lamp(!ui.paused)}${id(t.id)}<span class="rw-t">${esc(t.title)}</span><span class="rw-e">${esc(t.step)} · ${esc(t.since)}</span></button></li>`).join('')}</ul>
      <div class="row pad">${btn('nav', 'Открыть доску', { arg: 'board' })}</div>` : '<p class="quiet">Сейчас ничего не в работе.</p>'}`;
    const card = (c) => { if (c.type === 'question') { const q = qById(c.id); const a = ui.answers[q.id];
        return `<button type="button" class="obj" data-act="qopen" data-arg="${q.id}">${icon(KIND[q.kind][0])}<span class="obj-t"><b>${esc(q.title)}</b><span>${a ? `Ваш ответ: ${esc(a.label)}` : `Ждёт вас · держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}`}</span></span>${icon('right', 'dim')}</button>`; }
      const d = dByKey(c.id);
      return `<button type="button" class="obj pic" data-act="dopen" data-arg="${d.key}"><span class="obj-p">${shot(d.key, 'now', 'mac')}</span><span class="obj-t"><b>${esc(d.title)}</b><span>${dGroup(d) === 'waits' ? 'Дизайн ждёт вас · было и стало' : 'Дизайн утверждён'}</span></span>${icon('right', 'dim')}</button>`; };
    const msg = (m) => `<li class="msg ${m.from} ${m.status === 'sending' ? 'dim' : ''}" data-k="${m.key}"><div class="msg-g"><b>${m.from === 'you' ? 'Вы' : 'PM'}</b><time>${esc(m.at)}</time></div>
      <div class="msg-b"><div class="msg-t">${m.md ? md(m.text) : `<p>${esc(m.text)}</p>`}</div>${m.card ? card(m.card) : ''}${m.took ? `<p class="msg-m">ответил за ${esc(m.took)}</p>` : m.status ? `<p class="msg-m">${m.status === 'sending' ? 'Отправляем…' : `${icon('check')}Отправлено`}</p>` : ''}</div></li>`;
    const w = ui.wait;
    const wake = !w || w.state === 'sending' ? '' : w.state === 'failed' ? `<div class="wake fail">${icon('alert', 'bad')}<span>${esc(chatFail.text)}</span>${btn('chatretry', esc(chatFail.action), { icon: 'retry', f: 'chatretry' })}</div>`
      : w.state === 'queued' ? `<div class="wake">${lamp(false)}<span>${esc(chatWait[1].text)}</span></div>`
      : `<div class="wake busy"><span class="level" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(chatWait[2].text)} · <span class="num" data-elapsed>${w.sec ?? 0}</span> с</span></div>`;
    const emptyThread = `<div class="chat-empty">${icon('chat', 'state-i')}<h2 class="state-t">Спросите PM о проекте</h2><p class="state-p">PM знает задачи, вопросы и планы команды. Ответ приходит за минуту, пока раннер на связи.</p></div>`;
    const m = `<h1 class="vh">Чат с PM</h1><div class="thread" data-s="th"><div class="th-in">${load ? sk(4, 'wide') + loadingNote('чат') : ui.thread.length ? `<ol class="msgs" role="log" aria-label="Сообщения">${ui.thread.map(msg).join('')}</ol>` : emptyThread}
        <div class="wake-slot" role="status">${wake}</div></div></div>
      <div class="compose"><div class="chips" data-scroll-x>${chatPrompts.map((p) => `<button type="button" class="chip" data-act="prompt" data-arg="${esc(p)}" ${busy() || load ? 'disabled' : ''}>${esc(p)}</button>`).join('')}</div>
        <div class="field"><label class="vh" for="c-msg">Сообщение PM</label><textarea id="c-msg" rows="1" placeholder="Написать PM…" data-in="draft" data-f="draft" ${load ? 'disabled' : ''}>${esc(ui.draft)}</textarea>
        <button type="button" class="btn main sq" data-act="send" aria-label="Отправить" ${busy() || load ? 'disabled' : ''}>${icon('send')}</button></div></div>`;
    return narrow() ? { m } : { l, m, r };
  }

  // ---------- board ----------
  const runIcon = { done: 'check', live: 'play', fail: 'cifail' }, runWord = { done: 'Готово', live: 'Идёт', fail: 'Ошибка' };
  function runRows(openable) {
    return `<ul class="rows runs">${runs.map((r, i) => { const open = openable && ui.runOpen === i;
      const more = r.state === 'fail' ? esc(r.error) : r.state === 'live' ? 'Идёт сейчас. Стоимость растёт, пока задание не закончится.' : 'Завершено без ошибок.';
      return `<li><button type="button" class="rw run ${r.state}" data-act="${openable ? 'run' : 'runhome'}" data-arg="${i}" ${openable ? `aria-expanded="${open}"` : ''}>${r.state === 'live' && !ui.paused ? lamp(true) : icon(runIcon[r.state], r.state === 'fail' ? 'bad' : '')}<time>${esc(r.at)}</time><span class="rw-t">${esc(r.what)}<span class="vh">: ${runWord[r.state]}</span></span><span class="rw-e num">${esc(r.took)}</span></button>
        ${open ? `<div class="run-more"><p>${more}</p><p class="dim">Начато в ${esc(r.at)} · заняло ${esc(r.took)} · стоило ${esc(r.cost)}</p>${r.state === 'fail' ? btn('task', 'Открыть задачу #208', { arg: 208 }) : ''}</div>` : ''}</li>`; }).join('')}</ul>`;
  }
  const teamBlock = () => { const lv = liveTeam();
    return `${head('Команда сейчас', btn('pause', ui.paused ? 'Возобновить' : 'Пауза', { icon: ui.paused ? 'play' : 'pause', cls: 'small' }))}
      <ul class="rows">${team.map((t) => `<li><div class="rw still">${lamp(lv.includes(t), lv.includes(t) ? 'работает' : 'не работает')}<span class="rw-k">${esc(t.role)}</span><span class="rw-t">${esc(ui.paused ? 'На паузе' : t.doing)}</span></div></li>`).join('')}</ul>
      <h3 class="sub">Задания</h3>${runRows(true)}`; };
  function taskState(t) {
    if (t.ci === 'fail') return [icon('cifail', 'bad'), `<b class="bad">${esc(t.note)}</b>`];
    if (t.lane === 'blocked') return [icon('flag', 'acc'), `<b class="acc">${esc(t.note)}</b>`];
    if (t.lane === 'doing') return [lamp(!ui.paused, 'в работе'), `${esc(t.who)} · ${esc(t.step)} · ${esc(t.since)}`];
    if (t.lane === 'review') return [icon('eye'), esc(t.note)];
    if (t.lane === 'done') return [icon('check', 'dim'), 'Готово'];
    return [icon('ring', 'dim'), 'В очереди'];
  }
  function taskPane(t) {
    const q = qList().find((x) => x.id === t.id && !ui.answers[x.id]), d = dList().find((x) => x.issue === t.id);
    const [ic, text] = taskState(t);
    return `<div class="task">${head(`${id(t.id)} ${LANE[t.lane]}`, `<button type="button" class="btn ghost sq" data-act="taskclose" aria-label="Закрыть задачу" data-f="taskclose">${icon('x')}</button>`, 'p')}
      <div class="task-b"><h2 class="task-t" tabindex="-1" data-f="task-title">${esc(t.title)}</h2>
      <p class="task-s">${ic}<span>${text}</span></p>
      <dl class="read"><div><dt>Размер</dt><dd>${esc(t.size)}</dd></div>${t.who ? `<div><dt>Кто</dt><dd>${esc(t.who)}</dd></div>` : ''}${t.pr ? `<div><dt>PR</dt><dd>${id(t.pr)} ${t.ci === 'fail' ? `${icon('cifail', 'bad')}CI не пройден` : `${icon('ciok')}CI пройден`}</dd></div>` : ''}</dl>
      <div class="col">${q ? btn('qopen', q.kind === 'action' ? 'Открыть, что нужно сделать' : 'Ответить на вопрос', { arg: q.id, cls: 'main', icon: 'flag' }) : ''}${d ? btn('dopen', 'Смотреть дизайн', { arg: d.key, icon: 'design' }) : ''}${btn('asktask', 'Спросить PM о задаче', { arg: t.id, icon: 'chat' })}</div></div></div>`;
  }
  function boardView() {
    if (cur.scene === 'loading') return { m: head(esc(project.sprint), '', 'h1') + sk(9, 'wide') + loadingNote('доску'), r: head('Команда сейчас') + sk(4) };
    if (cur.scene === 'error') return { m: errorView('доску') };
    const all = tList();
    if (!all.length && !ui.newTask) return { m: stateView('board', 'Задач пока нет', 'Добавьте первую задачу или попросите PM составить план спринта.', btn('newtask', 'Новая задача', { cls: 'main', icon: 'plus', key: 'T', f: 'newtask-b' }) + btn('nav', 'Написать PM', { arg: 'chat', icon: 'chat' }), askAside()) };
    const row = (t) => { const [ic, text] = taskState(t);
      return `<li><button type="button" class="tr" data-act="task" data-arg="${t.id}" data-f="t-${t.id}" ${ui.taskOpen === t.id ? 'aria-current="true"' : ''}><span class="tr-i">${ic}</span>${id(t.id)}<span class="tr-t">${esc(t.title)}</span><span class="tr-z">${esc(t.size)}</span><span class="tr-s">${t.pr && ui.bView === 'pr' ? `PR ${id(t.pr)} · ` : ''}${text}</span>${icon('cr', 'dim')}</button></li>`; };
    const blocked = all.filter((t) => t.lane === 'blocked').length;
    const groups = ui.bView === 'pr' ? `<h2 class="lane">Открытые PR <span class="num">${all.filter((t) => t.pr).length}</span></h2><ul class="tbl">${all.filter((t) => t.pr).map(row).join('')}</ul>`
      : LANES.map(([k, label]) => { const list = all.filter((t) => t.lane === k); const n = k === 'done' && !off() ? project.done : list.length; const fold = k === 'done' && !ui.doneOpen;
        const add = k === 'next' && ui.newTask ? `<li class="tr new"><span class="tr-i">${icon('plus')}</span><label class="vh" for="nt">Название новой задачи</label><input id="nt" type="text" placeholder="Название задачи, Enter — добавить" data-in="newTaskText" data-f="newtask" autocomplete="off">${btn('addtask', 'Добавить', { cls: 'main small' })}${btn('canceltask', 'Отмена', { cls: 'small' })}</li>` : '';
        if (!list.length && !add) return '';
        return `<h2 class="lane">${k === 'done' ? `<button type="button" class="fold" data-act="donefold" aria-expanded="${!fold}">${icon(fold ? 'cr' : 'cd')}${label} <span class="num">${n}</span></button>` : `${label} <span class="num">${n}</span>`}</h2>
          ${fold ? '' : `<ul class="tbl">${add}${list.map(row).join('')}</ul>${k === 'done' && n > list.length ? `<p class="quiet">Показаны последние ${list.length} из ${n}.</p>` : ''}`}`; }).join('');
    const table = `${head(`${off() ? 'Спринт не начат' : `${esc(project.sprint)}: готово ${project.done} из ${project.total}`}`, `<span class="ph-n">${off() ? '' : `демо ${esc(project.demo)}${blocked ? ` · мешает: ${blocked}` : ''}`}</span><span class="push"></span>
        <div class="seg" role="group" aria-label="Вид доски">${[['tasks', 'Задачи'], ['pr', 'PR']].map(([v, t]) => `<button type="button" data-act="bview" data-arg="${v}" aria-pressed="${ui.bView === v}">${t}</button>`).join('')}</div>${btn('newtask', 'Новая задача', { cls: 'main', icon: 'plus', key: 'T', f: 'newtask-b' })}`, 'h1')}
      <div class="tbl-wrap" data-s="tb">${narrow() ? `<div class="now-mini"><span class="lamps">${team.map((t) => lamp(liveTeam().includes(t))).join('')}</span>${liveTeam().map((t) => `<span><b>${esc(t.role)}</b> ${esc(t.doing)}</span>`).join('') || '<span>Команда не работает</span>'}</div>` : ''}${groups}
        ${narrow() ? `<div class="team-n">${teamBlock()}</div>` : ''}</div>`;
    const t = ui.taskOpen && tById(ui.taskOpen);
    if (narrow()) return { m: table, r: t ? `<div class="back">${btn('taskclose', 'Доска', { icon: 'cl', cls: 'ghost' })}</div>${taskPane(t)}` : '', show: t ? 'r' : 'm' };
    if (bp() === 'w') { const sel = t || tById(ui.bSel) || all[0]; return { l: table, m: sel ? taskPane(sel) : '', r: teamBlock() }; }
    return { m: table, r: t ? taskPane(t) : teamBlock() };
  }

  // ---------- designs ----------
  function designsView() {
    if (cur.scene === 'loading') return { l: head('Дизайн', '', 'h1') + sk(6) + loadingNote('дизайны'), m: `<div class="viewer"><div class="v-top">${sk(1, 'wide')}</div><div class="stage"><div class="frames" data-lay="${narrow() ? 'phone' : 'mac'}"><div class="shot sk" style="--ar:${narrow() ? 0.5 : 1.6}"></div></div></div></div>`, r: bp() === 's' ? '' : head('Что изменилось') + sk(4), show: 'l' };
    if (cur.scene === 'error') return { m: errorView('дизайны') };
    if (off()) return { m: stateView('design', 'Дизайнов пока нет', 'Они появятся, когда команда приложит экраны к задаче.', btn('nav', 'К доске', { arg: 'board', cls: 'main' }), askAside()) };
    const vis = dVisible(), wait = dWaiting();
    const d = dByKey(ui.dSel) ?? vis[0] ?? designs[0];
    const dev = ui.dDev ?? (narrow() ? 'phone' : 'mac');
    const row = (x) => `<li><button type="button" class="dr" data-act="dsel" data-arg="${x.key}" data-f="d-${x.key}" ${x.key === d.key ? 'aria-current="true"' : ''}><span class="dr-p">${shot(x.key, 'now', 'mac') ?? icon('design', 'dim')}</span><span class="dr-t">${esc(x.title)}</span><span class="dr-m">${id(x.issue)}<span>${x.state === 'nopics' ? 'без экранов' : x.isNew ? 'новый экран' : ago(x.age)}</span></span></button></li>`;
    const groups = D_GROUPS.map(([g, label]) => { const list = vis.filter((x) => dGroup(x) === g); if (!list.length) return '';
      const open = ui.dFind ? true : ui.dFold[g] ?? (g === 'waits' || (!wait.length && g === 'working'));
      return `<h2 class="lane"><button type="button" class="fold" data-act="dfold" data-arg="${g}" aria-expanded="${open}">${icon(open ? 'cd' : 'cr')}${label} <span class="num">${list.length}</span></button></h2>${open ? `<ul class="dlist">${list.map(row).join('')}</ul>` : ''}`; }).join('');
    const l = `${head('Дизайн', `<span class="ph-n">${wait.length ? `${wait.length} ${plural(wait.length, ['ждёт', 'ждут', 'ждут'])} вас` : 'ничего не ждёт'}</span>`, 'h1')}
      <div class="l-top"><div class="field find-f">${icon('search')}<label class="vh" for="d-find">Найти дизайн</label><input id="d-find" type="search" placeholder="Найти дизайн" value="${esc(ui.dFind)}" data-in="dFind" data-f="dfind" autocomplete="off">${kbd('/')}</div></div>
      <div class="dgroups" data-s="dl">${groups || '<p class="quiet">Ничего не найдено.</p>'}</div>`;

    // The stage: both pictures lie in one box, so the switch never moves anything.
    const hasWas = Boolean(shot(d.key, 'was', 'mac')), hasNow = Boolean(shot(d.key, 'now', 'mac'));
    const mode = !hasWas ? 'now' : ui.dMode === 'side' && narrow() ? 'now' : ui.dMode;
    const devs = mode === 'side' && dev === 'both' ? ['mac'] : dev === 'both' ? ['mac', 'phone'] : [dev];
    const marks = (dv) => (ui.dMarks && hasWas && MARKS[d.key]?.[dv] ? `<span class="marks" aria-hidden="true">${MARKS[d.key][dv].map(([x, y, w, h], i) => `<i class="mark ${x < 24 ? 'in' : ''}" data-n="${i + 1}" style="left:${(x / SIZE[dv][0]) * 100}%;top:${(y / SIZE[dv][1]) * 100}%;width:${(w / SIZE[dv][0]) * 100}%;height:${(h / SIZE[dv][1]) * 100}%"><b>${i + 1}</b></i>`).join('')}</span>` : '');
    const DEVN = { mac: 'Mac', phone: 'iPhone' };
    const fig = (dv, when) => `<figure class="shot" data-dev="${dv}" style="--ar:${SIZE[dv][0] / SIZE[dv][1]}" ${when ? '' : 'data-peek'}><figcaption><b class="cap-now">${when === 'was' ? 'Было' : 'Стало'}</b>${when ? '' : '<b class="cap-was">Было</b>'}<span>${DEVN[dv]}</span></figcaption>
      <div class="lays">${when ? `<div class="lay">${shot(d.key, when, dv)}</div>` : `${hasWas ? `<div class="lay was">${shot(d.key, 'was', dv)}</div>` : ''}<div class="lay now">${shot(d.key, 'now', dv)}</div>`}${marks(dv)}</div></figure>`;
    const frames = mode === 'side' ? devs.map((dv) => fig(dv, 'was') + fig(dv, 'now')).join('') : devs.map((dv) => fig(dv, null)).join('');
    const g = dGroup(d), a = ui.answers[d.issue], q = qById(d.issue), left = wait.filter((x) => x.key !== d.key);
    const nopic = `<div class="nopic">${icon('design', 'state-i')}<h3 class="state-t">Команда не приложила экраны</h3><p class="state-p">${esc(d.why)} Решить можно по описанию в задаче или попросить экраны.</p>
      <div class="row">${ui.dAsked[d.key] ? `<p class="done-line">${icon('check', 'acc')}<span>PM получил просьбу приложить экраны.</span></p>` : btn('askpics', 'Попросить экраны', { cls: 'main', f: 'askpics' })}${btn('task', 'Открыть задачу', { arg: d.issue })}</div></div>`;
    const seg = (name, act, list, curv) => `<div class="seg" role="group" aria-label="${name}">${list.map(([v, t, ic]) => `<button type="button" data-act="${act}" data-arg="${v}" aria-pressed="${curv === v}">${ic ? icon(ic) : ''}<span>${t}</span></button>`).join('')}</div>`;
    const tools = !hasNow ? '' : `<div class="v-tools">${hasWas ? seg('Сравнение', 'dmode', [['was', 'Было'], ['now', 'Стало']].concat(narrow() ? [] : [['side', 'Рядом']]), mode) : `<p class="newnote">${icon('info')}Новый экран — сравнивать не с чем</p>`}
        ${seg('Устройство', 'ddev', [['mac', 'Mac', 'mac'], ['phone', 'iPhone', 'phone']].concat(narrow() ? [] : [['both', 'Оба', 'both']]), dev)}
        ${hasWas ? `<button type="button" class="btn tgl" data-act="dmarks" aria-pressed="${ui.dMarks}">${icon('marks')}<span>Отличия</span>${kbd('D')}</button>` : ''}
        ${bp() === 's' ? `<span class="push"></span><button type="button" class="btn tgl" data-act="dinfo" aria-pressed="${ui.dInfo}" data-f="dinfo">${icon('info')}<span>Зачем и что изменилось</span>${kbd('I')}</button>` : ''}</div>`;
    const receipt = a ? `<p class="done-line">${icon('check', 'acc')}<span><b>${a.verb === 'ok' ? 'Утверждено.' : 'Отправлено на доработку.'}</b> ${a.verb === 'ok' ? 'Команда берёт задачу в работу.' : 'Команда переделает и покажет снова.'}</span></p><span class="push"></span>
        ${left.length ? btn('dnext', `Следующий дизайн · ${plural(left.length, ['остался', 'осталось', 'осталось'])} ${left.length}`, { cls: 'main', icon: 'right', key: 'N', f: 'dnext' }) : `<span class="all-done">Все дизайны просмотрены</span>${btn('nav', 'К доске', { arg: 'board', cls: 'main', f: 'dnext' })}`}` : '';
    const form = ui.dForm ? `<div class="d-form"><label for="d-text">${ui.dForm === 'reject' ? 'Что переделать' : 'Комментарий к экрану'}</label><textarea id="d-text" rows="2" data-in="dText" data-f="dtext" placeholder="${ui.dForm === 'reject' ? 'Например: итог слишком мелкий на телефоне' : 'Заметка для команды, решение не принимается'}">${esc(ui.dText)}</textarea>
        <div class="row">${btn('dformsend', ui.dForm === 'reject' ? 'Отправить на доработку' : 'Сохранить комментарий', { cls: 'main', f: 'dformsend' })}${btn('dformclose', 'Отмена')}<span class="need" role="alert">${ui.dNeed ? 'Напишите, что переделать.' : ''}</span></div></div>` : '';
    const decide = g === 'waits' ? `${form}<div class="d-bar">${q?.advice && !narrow() ? `<p class="d-adv"><b>Команда советует.</b> ${esc(q.advice)}</p>` : ''}<span class="push"></span>
        <button type="button" class="btn ${narrow() ? 'sq' : ''}" data-act="dform" data-arg="comment" aria-label="Комментарий" data-f="dcomment">${icon('pen')}${narrow() ? '' : `<span>Комментарий</span>${kbd('C')}`}</button>${btn('dform', 'Отклонить', { arg: 'reject', key: 'R', f: 'dreject' })}${btn('approve', 'Утвердить', { cls: 'main', icon: 'check', key: 'A', f: 'approve' })}</div>`
      : a ? `<div class="d-bar">${receipt}</div>`
      : `<div class="d-bar quiet-bar"><p class="d-adv">${g === 'merged' ? `${icon('check')}Влито ${ago(d.age)}. Решение не требуется.` : `${icon('ring')}В работе у команды. Решение понадобится позже.`}</p></div>`;
    const notes = d.comments.concat((ui.dNotes[d.key] ?? []).map((t) => ({ who: 'Вы', text: t })));
    const info = `<h3 class="sub first">Зачем</h3><p class="why">${esc(d.why)}</p>
      ${d.changes.length ? `<h3 class="sub">Что изменилось</h3><ol class="chg">${d.changes.map((c, i) => `<li data-mark="${i + 1}" tabindex="0"><b class="n">${i + 1}</b><span>${esc(c)}</span></li>`).join('')}</ol>` : ''}
      ${d.screens.length ? `<h3 class="sub">Экраны</h3><p class="why">${esc(d.screens.join(', '))}</p>` : ''}
      ${notes.length ? `<h3 class="sub">Комментарии</h3><ul class="notes">${notes.map((c) => `<li><b>${esc(c.who)}</b> ${esc(c.text)}</li>`).join('')}</ul>` : ''}
      ${narrow() && q?.advice && g === 'waits' ? `<h3 class="sub">Совет команды</h3><p class="why">${esc(q.advice)}</p>` : ''}`;
    const pos = wait.indexOf(d) + 1;
    const m = `<div class="viewer">${narrow() ? `<div class="back">${btn('dback', 'Дизайн', { icon: 'cl', cls: 'ghost' })}<span class="num">${pos ? `${pos} из ${wait.length}` : ''}</span></div>` : ''}
      <div class="v-scroll" data-s="vs"><div class="v-top"><h2 class="v-t" tabindex="-1" data-f="d-title">${id(d.issue)} ${esc(d.title)}</h2>${tools}</div>
      <div class="stage" data-mode="${mode}">${hasNow ? `<div class="frames" data-lay="${mode === 'side' ? `side-${devs[0]}` : dev}">${frames}</div>` : nopic}</div>
      ${narrow() ? `<div class="v-info">${info}</div>` : ''}</div>${decide}</div>`;
    const infoPane = `${head('О дизайне', bp() === 's' ? `<button type="button" class="btn ghost sq" data-act="dinfo" aria-label="Закрыть">${icon('x')}</button>` : '')}<div class="info" data-s="di">${info}</div>`;
    return { l, m, r: narrow() || (bp() === 's' && !ui.dInfo) ? '' : infoPane, show: ui.dOpen ? 'm' : 'l', float: bp() === 's' };
  }

  // ---------- keys bar, palette, sheet, receipt ----------
  function keys() {
    const k = (keysHtml, text, extra = '') => `<span class="kh ${extra}">${keysHtml}<span>${text}</span></span>`;
    const by = {
      home: [k(kbd('Enter'), 'ответить по очереди')],
      questions: [k(kbd('J') + kbd('K'), 'вопросы'), k(kbd('A') + kbd('B') + kbd('C'), 'вариант'), k(kbd('Enter'), 'ответить')],
      chat: [k(kbd('/'), 'писать PM'), k(kbd('Enter'), 'отправить'), k(kbd('Shift') + kbd('Enter'), 'новая строка')],
      board: [k(kbd('J') + kbd('K'), 'задачи'), k(kbd('Enter'), 'открыть'), k(kbd('T'), 'новая задача'), k(kbd('Esc'), 'закрыть')],
      designs: [k(kbd('B'), 'было / стало'), k(kbd('D'), 'отличия'), k(kbd('M'), 'устройство', 'x'), k(kbd('J') + kbd('K'), 'дизайны', 'x'), k(kbd('A'), 'утвердить'), k(kbd('R'), 'отклонить'), k(kbd('C'), 'комментарий', 'x')],
    }[cur.screen];
    return `${by.join('')}${ui.pending ? k(kbd('Z'), 'отменить ответ') : ''}<span class="push"></span>${k(kbd('1') + '–' + kbd('5'), 'разделы', 'x')}${k(kbd('⌘K'), 'команды')}<time class="num">${esc(NOW)}</time>`;
  }
  function commands() {
    const n = waiting().length;
    return [
      ...NAV.map(([s, ic, label], i) => ({ ic, label, hint: String(i + 1), run: () => go(s) })),
      ...(n ? [{ ic: 'flag', label: `Ответить по очереди · ${n}`, run: () => acts.turn() }] : []),
      { ic: 'plus', label: 'Новая задача', hint: 'T', run: () => acts.newtask() },
      ...shown().map((q) => ({ ic: KIND[q.kind][0], label: `Вопрос #${q.id}: ${q.title}`, run: () => acts.qopen(q.id) })),
      ...tList().map((t) => ({ ic: 'board', label: `Задача #${t.id}: ${t.title}`, run: () => acts.task(t.id) })),
      ...dList().map((d) => ({ ic: 'design', label: `Дизайн #${d.issue}: ${d.title}`, run: () => acts.dopen(d.key) })),
      ...chatPrompts.map((p) => ({ ic: 'chat', label: `Спросить PM: ${p}`, run: () => acts.ask(p) })),
    ];
  }
  const palHits = () => { const f = ui.pal.q.trim().toLowerCase(); return commands().filter((c) => !f || c.label.toLowerCase().includes(f)); };
  const palList = () => { const hits = palHits(); ui.pal.i = Math.min(ui.pal.i, Math.max(0, hits.length - 1));
    return hits.length ? hits.map((c, i) => `<li role="option" id="po-${i}" aria-selected="${i === ui.pal.i}" data-act="palrun" data-arg="${i}">${icon(c.ic)}<span>${esc(c.label)}</span>${c.hint ? kbd(c.hint) : ''}</li>`).join('') : '<li class="quiet" role="option" aria-disabled="true">Ничего не найдено</li>'; };
  function over() {
    if (ui.pal) return `<div class="scrim" data-act="palclose"></div><div class="pal" role="dialog" aria-modal="true" aria-label="Найти или выполнить"><div class="field">${icon('search')}<label class="vh" for="pal-in">Команда, задача, вопрос или дизайн</label>
      <input id="pal-in" type="text" placeholder="Команда, задача, вопрос или дизайн" data-in="pal" data-f="pal" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="pal-l" value="${esc(ui.pal.q)}">${kbd('Esc')}</div><ul class="pal-l" id="pal-l" role="listbox" aria-label="Команды">${palList()}</ul></div>`;
    if (ui.sheet) return `<div class="scrim" data-act="sheetclose"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="Ещё"><ul class="rows">
      <li><button type="button" class="rw" data-act="nav" data-arg="home" data-f="sheet-first">${icon('home')}<span class="rw-t">Сводка</span></button></li><li><button type="button" class="rw" data-act="team">${icon('action')}<span class="rw-t">Команда</span></button></li>
      <li><button type="button" class="rw" data-act="pal">${icon('search')}<span class="rw-t">Найти или выполнить</span></button></li></ul>${btn('sheetclose', 'Закрыть', { cls: 'wide' })}</div>`;
    return '';
  }
  function receipt() {
    const p = ui.pending;
    if (p) return `<div class="receipt" role="status">${icon('check', 'draw')}<span class="rc-t">${id(p.id)} <b>${esc(ui.answers[p.id].label)}</b></span><span class="rc-s">Отправим через <span class="num" data-left>${UNDO_S}</span> с</span>${btn('undo', 'Отменить', { icon: 'undo', key: 'Z', f: 'undo' })}<i class="rc-bar"></i></div>`;
    if (ui.sentNote) return `<div class="receipt sent" role="status">${icon('check')}<span class="rc-t">${id(ui.sentNote)} <b>Ответ отправлен команде</b></span></div>`;
    return '';
  }

  // ---------- painting: a region is replaced only when its markup changed, so motion and scroll survive ----------
  function paint(name, node, html) {
    if (cache[name] === html) return;
    const active = root.activeElement, inside = active && node.contains(active);
    const fkey = inside ? active.dataset.f : null, sel = inside && 'selectionStart' in active && active.type !== 'radio' ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = [...node.querySelectorAll('[data-s]')].map((e) => [e.dataset.s, e.scrollTop]);
    node.innerHTML = html; cache[name] = html;
    for (const [k, top] of scroll) { const e = node.querySelector(`[data-s="${k}"]`); if (e) e.scrollTop = top; }
    if (inside) { const again = fkey && node.querySelector(`[data-f="${fkey}"]`); if (again) { again.focus({ preventScroll: true }); if (sel) try { again.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ } } else app.focus({ preventScroll: true }); }
  }
  const VIEWS = { home, questions: questionsView, chat: chatView, board: boardView, designs: designsView };
  function render() {
    const v = VIEWS[cur.screen](), n = narrow();
    app.dataset.theme = cur.theme; app.dataset.motion = cur.motion; app.dataset.screen = cur.screen; app.dataset.bp = bp();
    const show = n ? v.show ?? 'm' : '';
    // On the phone an opened question, design or task takes the whole screen.
    const deep = n && ((cur.screen === 'board' && v.show === 'r') || (cur.screen !== 'board' && v.show === 'm'));
    app.toggleAttribute('data-deep', deep); app.toggleAttribute('data-float', Boolean(v.float && v.r)); app.toggleAttribute('data-busy', cur.scene === 'loading');
    paint('strip', el.strip, strip()); paint('tabs', el.tabs, tabs()); paint('bar', el.bar, bar()); paint('keys', el.keys, keys());
    for (const k of ['l', 'm', 'r']) { paint(k, el[k], v[k] ?? ''); el[k].toggleAttribute('data-on', n ? show === k : Boolean(v[k])); }
    paint('receipt', el.receipt, receipt()); paint('over', el.over, over());
    // Counters roll like an odometer when their value changes.
    for (const e of app.querySelectorAll('[data-tick]')) { const k = e.dataset.tick, val = e.textContent; if (k in seen && seen[k] !== val && moving() && !e.classList.contains('tick-go')) { e.dataset.prev = seen[k]; e.classList.add('tick-go'); } seen[k] = val; }
    if (!booted) { booted = true; fx('.strip', 'fx-boot'); later(() => el.strip.classList.remove('fx-boot'), 1200); }
    if (moving()) for (const [s, c] of fxq) { const e = app.querySelector(s); if (e) { e.classList.remove(c); void e.offsetWidth; e.classList.add(c); } }
    fxq = [];
    if (ui.toEnd) { const th = app.querySelector('.thread'); if (th) th.scrollTop = th.scrollHeight; ui.toEnd = false; }
    if (wantFocus) { const e = app.querySelector(wantFocus); wantFocus = null; if (e) e.focus({ preventScroll: true }); }
    reveal(app.querySelector('.pane [aria-current="true"]'));
    const ta = app.querySelector('#c-msg'); if (ta) grow(ta);
  }
  /** Scrolls the row's own list only: scrollIntoView would also move the page around the prototype. */
  function reveal(e) {
    let box = e?.parentElement; while (box && box !== app && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box || box === app) return;
    const r = e.getBoundingClientRect(), b = box.getBoundingClientRect(), k = b.height / box.offsetHeight || 1;
    if (r.top < b.top) box.scrollTop -= (b.top - r.top) / k; else if (r.bottom > b.bottom) box.scrollTop += (r.bottom - b.bottom) / k;
  }
  const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight + 2, 160)}px`; };
  const focus = (sel) => { wantFocus = sel; };

  // ---------- actions ----------
  function go(screen, patch) {
    ui.pal = null; ui.sheet = false; Object.assign(ui, patch);
    if (screen !== cur.screen) { fx('.work', 'fx-in'); ui.toEnd = true; cur.screen = screen; state.onNavigate?.(screen); }
    render();
  }
  /** An answer waits five seconds before it is sent; one answer waits at a time. */
  function answer(qid, label, verb = 'ok') {
    commit(); ui.answers[qid] = { label, verb, sent: false }; ui.pending = { id: qid, left: UNDO_S }; ui.sentNote = null;
    say(`Ответ на #${qid} записан: ${label}. Отправим через ${UNDO_S} секунд, можно отменить.`);
    const tickDown = () => { if (!ui.pending || ui.pending.id !== qid) return; ui.pending.left -= 1; const e = app.querySelector('[data-left]'); if (e) e.textContent = ui.pending.left; if (ui.pending.left <= 0) { commit(); render(); } else ui.pending.t = later(tickDown, 1000); };
    ui.pending.t = later(tickDown, 1000);
  }
  function commit() {
    const p = ui.pending; if (!p) return; clearTimeout(p.t); ui.answers[p.id].sent = true; ui.pending = null; ui.sentNote = p.id;
    say(`Ответ на #${p.id} отправлен`); later(() => { if (ui.sentNote === p.id) { ui.sentNote = null; render(); } }, 1800);
  }
  const nextQ = (from) => { const list = shown().filter((q) => !ui.answers[q.id]); const order = shown(); const i = order.findIndex((q) => q.id === from); return (order.slice(i + 1).find((q) => !ui.answers[q.id]) ?? list[0])?.id; };
  function answerQ(label, verb) {
    const q = qById(ui.qSel); if (!q || ui.answers[q.id]) return;
    const next = nextQ(q.id); answer(q.id, label, verb);
    if (next) { ui.qSel = next; fx('.q', 'fx-swap'); focus('[data-f="q-title"]'); } else ui.qOpen = false;
    render();
  }
  function moveSel(step) {
    if (cur.screen === 'questions') { const list = ui.qView === 'done' ? decided() : shown(); if (!list.length) return; const i = Math.max(0, list.findIndex((q) => q.id === ui.qSel)); ui.qSel = list[Math.min(list.length - 1, Math.max(0, i + step))].id; fx('.q', 'fx-swap'); render(); }
    else if (cur.screen === 'board') { const rows = [...app.querySelectorAll('.tr[data-arg]')]; if (!rows.length) return; const i = rows.findIndex((r) => r === root.activeElement); const e = rows[Math.min(rows.length - 1, Math.max(0, i + step))]; e.focus(); reveal(e); ui.bSel = Number(e.dataset.arg); if (bp() === 'w') { ui.taskOpen = ui.bSel; render(); } }
    else if (cur.screen === 'designs') { const list = D_GROUPS.flatMap(([g]) => dVisible().filter((d) => dGroup(d) === g)); const i = list.findIndex((d) => d.key === ui.dSel); const d = list[Math.min(list.length - 1, Math.max(0, i + step))]; if (d) acts.dsel(d.key); }
  }
  function send(text) {
    text = text.trim(); if (!text || busy() || cur.scene === 'loading') return;
    const m = { from: 'you', at: TIME, text, key: ui.seq++, status: 'sending' };
    ui.thread.push(m); ui.draft = ''; ui.wait = { state: 'sending' }; ui.toEnd = true; fx(`.msg[data-k="${m.key}"]`, 'fx-rise'); render();
    later(() => { m.status = 'sent'; say('Отправлено'); runPm(); }, chatWait[0].ms);
  }
  function runPm() {
    ui.wait = { state: 'queued' }; ui.toEnd = true; render();
    later(() => { ui.wait = { state: 'working', sec: 0 }; ui.toEnd = true; render();
      const beat = () => { if (ui.wait?.state !== 'working') return; ui.wait.sec += 1; const e = app.querySelector('[data-elapsed]'); if (e) e.textContent = ui.wait.sec; ui.wait.t = later(beat, 1000); };
      ui.wait.t = later(beat, 1000);
      later(() => { clearTimeout(ui.wait?.t); const k = ui.seq++; ui.thread.push({ from: 'pm', at: TIME, text: chatReply, key: k, took: `${Math.round(chatWait[2].ms / 1000)} с` }); ui.wait = null; ui.toEnd = true; fx(`.msg[data-k="${k}"]`, 'fx-rise'); render(); }, chatWait[2].ms);
    }, chatWait[1].ms);
  }
  const acts = {
    nav: (s) => go(s, s === 'questions' ? { qOpen: false, qView: 'wait' } : s === 'designs' ? { dOpen: false } : s === 'board' ? { taskOpen: null } : {}),
    pal: () => { ui.sheet = false; ui.pal = { q: '', i: 0 }; focus('[data-f="pal"]'); render(); },
    palclose: () => { ui.pal = null; focus('[data-f="pal-open"]'); render(); },
    palrun: (i) => { const c = palHits()[Number(i)]; if (!c) return; ui.pal = null; c.run(); },
    sheet: () => { ui.sheet = true; fx('.sheet', 'fx-up'); focus('[data-f="sheet-first"]'); render(); },
    sheetclose: () => { ui.sheet = false; render(); },
    retry: () => { ui.retrying = true; render(); later(() => { ui.retrying = false; say('Не удалось загрузить'); focus('[data-f="retry"]'); render(); }, 900); },
    team: () => go('board', { taskOpen: null, sheet: false }),
    lane: () => go('board', { taskOpen: null, bView: 'tasks' }),
    ask: (p) => { go('chat'); send(p); },
    // questions
    turn: () => { const q = waiting()[0]; if (!q) return; go('questions', { qSel: q.id, qOpen: true, qView: 'wait' }); focus('[data-f="q-title"]'); fx('.pane-m', 'fx-push'); render(); },
    qview: (v) => { ui.qView = v; ui.qSel = (v === 'done' ? decided() : shown())[0]?.id ?? ui.qSel; render(); },
    qsel: (n) => { ui.qSel = Number(n); if (narrow()) { ui.qOpen = true; fx('.pane-m', 'fx-push'); focus('[data-f="q-title"]'); } else fx('.q', 'fx-swap'); render(); },
    qopen: (n) => { const a = ui.answers[n]; go('questions', { qSel: Number(n), qOpen: true, qView: a?.sent ? 'done' : 'wait' }); },
    qback: () => { ui.qOpen = false; fx('.pane-l', 'fx-pop'); render(); },
    opt: (v) => { ui.opt[ui.qSel] = v; focus(`[data-f="opt-${v}"]`); render(); },
    answer: () => { const q = qById(ui.qSel), o = q?.options?.find((x) => x.id === ui.opt[q.id]); if (o) answerQ(o.label); },
    advised: () => { const q = qById(ui.qSel), o = q?.options?.find((x) => x.advised); if (o) { ui.opt[q.id] = o.id; answerQ(o.label); } },
    done: () => answerQ('Сделано'), yes: () => answerQ('Выпускать'), no: () => answerQ('Не выпускать', 'no'),
    qdesign: () => { const q = qById(ui.qSel); if (q?.design) acts.dopen(q.design); },
    askq: (n) => { go('chat', { draft: `Вопрос #${n}: ` }); focus('[data-f="draft"]'); render(); },
    undo: () => { const p = ui.pending; if (!p) return; clearTimeout(p.t); delete ui.answers[p.id]; ui.pending = null; say(`Ответ на #${p.id} отменён`); if (cur.screen === 'questions') { ui.qSel = p.id; ui.qView = 'wait'; } render(); },
    // board
    task: (n) => { const same = cur.screen === 'board'; go('board', { taskOpen: Number(n), bSel: Number(n), sheet: false }); if (!same || bp() !== 'w') fx(narrow() ? '.pane-r' : '.task', narrow() ? 'fx-push' : 'fx-rail'); if (narrow()) focus('[data-f="task-title"]'); render(); },
    taskclose: () => { const n = ui.taskOpen; ui.taskOpen = null; if (narrow()) fx('.pane-m', 'fx-pop'); focus(`[data-f="t-${n}"]`); render(); },
    run: (i) => { ui.runOpen = ui.runOpen === Number(i) ? null : Number(i); render(); },
    runhome: (i) => go('board', { runOpen: Number(i), taskOpen: null }),
    donefold: () => { ui.doneOpen = !ui.doneOpen; render(); },
    bview: (v) => { ui.bView = v; render(); },
    pause: () => { ui.paused = !ui.paused; say(ui.paused ? 'Команда на паузе' : 'Команда работает'); render(); },
    newtask: () => { go('board', { newTask: true, bView: 'tasks', taskOpen: narrow() ? null : ui.taskOpen }); focus('[data-f="newtask"]'); render(); },
    addtask: () => { const t = (ui.newTaskText ?? '').trim(); if (!t) { focus('[data-f="newtask"]'); render(); return; } const n = 234 + ui.added.length; ui.added.push({ id: n, title: t, lane: 'next', size: 'не оценена' }); ui.newTask = false; ui.newTaskText = ''; say(`Задача #${n} добавлена в «Дальше»`); focus(`[data-f="t-${n}"]`); fx(`[data-f="t-${n}"]`, 'fx-rise'); render(); },
    canceltask: () => { ui.newTask = false; ui.newTaskText = ''; focus('[data-f="newtask-b"]'); render(); },
    asktask: (n) => { go('chat', { draft: `Что с задачей #${n}?` }); focus('[data-f="draft"]'); render(); },
    // designs
    dsel: (k) => { ui.dSel = k; ui.dForm = null; ui.dText = ''; ui.dNeed = false; ui.dMode = 'now'; if (narrow()) { ui.dOpen = true; fx('.pane-m', 'fx-push'); focus('[data-f="d-title"]'); } else fx('.stage', 'fx-swap'); render(); },
    dopen: (k) => { go('designs', { dSel: k, dOpen: true, dForm: null, dMode: 'now', dFind: '' }); },
    dback: () => { ui.dOpen = false; fx('.pane-l', 'fx-pop'); render(); },
    dfold: (g) => { const open = ui.dFold[g] ?? (g === 'waits' || (!dWaiting().length && g === 'working')); ui.dFold[g] = !open; render(); },
    dmode: (v) => { if (ui.dMode === v) return; ui.dMode = v; say(v === 'was' ? 'Было' : v === 'now' ? 'Стало' : 'Было и стало рядом'); fx('.shot figcaption', 'fx-stamp'); render(); },
    flip: () => { const d = dByKey(ui.dSel); if (d && shot(d.key, 'was', 'mac')) acts.dmode(ui.dMode === 'now' ? 'was' : 'now'); },
    ddev: (v) => { ui.dDev = v; fx('.stage', 'fx-swap'); render(); },
    dmarks: () => { ui.dMarks = !ui.dMarks; render(); },
    dinfo: () => { ui.dInfo = !ui.dInfo; if (ui.dInfo) fx('.pane-r', 'fx-rail'); render(); },
    approve: () => { const d = dByKey(ui.dSel); if (!d || dGroup(d) !== 'waits') return; ui.dForm = null; answer(d.issue, 'Утверждено'); focus('[data-f="dnext"]'); render(); },
    dform: (kind) => { ui.dForm = kind; ui.dNeed = false; focus('[data-f="dtext"]'); render(); },
    dformclose: () => { const back = ui.dForm === 'reject' ? 'dreject' : 'dcomment'; ui.dForm = null; ui.dText = ''; focus(`[data-f="${back}"]`); render(); },
    dformsend: () => { const d = dByKey(ui.dSel), t = ui.dText.trim();
      if (ui.dForm === 'reject') { if (!t) { ui.dNeed = true; focus('[data-f="dtext"]'); render(); return; } ui.dForm = null; ui.dText = ''; answer(d.issue, `На доработку: ${t}`, 'no'); focus('[data-f="dnext"]'); }
      else { if (t) { (ui.dNotes[d.key] ??= []).push(t); say('Комментарий сохранён'); if (bp() === 's') ui.dInfo = true; } ui.dForm = null; ui.dText = ''; focus('[data-f="dcomment"]'); }
      render(); },
    dnext: () => { const next = dWaiting()[0]; if (next) { ui.dSel = next.key; ui.dMode = 'now'; fx('.stage', 'fx-swap'); focus('[data-f="d-title"]'); render(); } },
    askpics: () => { ui.dAsked[ui.dSel] = true; say('PM получил просьбу приложить экраны'); render(); },
    // chat
    send: () => { send(ui.draft); focus('[data-f="draft"]'); render(); },
    prompt: (p) => send(p),
    chatretry: () => { ui.wait = null; focus('[data-f="draft"]'); runPm(); },
  };

  // ---------- events ----------
  const onClick = (e) => {
    const t = e.target.closest('[data-act]'); if (!t || !app.contains(t) || t.disabled) return;
    acts[t.dataset.act]?.(t.dataset.arg);
    if (!root.activeElement) app.focus({ preventScroll: true });
  };
  const onChange = (e) => { if (e.target.dataset.chg === 'opt') acts.opt(e.target.value); };
  const onInput = (e) => {
    const k = e.target.dataset.in; if (!k) return;
    if (k === 'pal') { ui.pal.q = e.target.value; ui.pal.i = 0; app.querySelector('.pal-l').innerHTML = palList(); cache.over = null; return; }
    ui[k] = e.target.value;
    if (k === 'draft') grow(e.target);
    if (k === 'dFind') render();
  };
  const typingIn = (t) => t.matches?.('input:not([type=radio]), textarea, select, [contenteditable]');
  function fieldKey(e, t) {
    const k = t.dataset.in;
    if (e.key === 'Escape') { if (k === 'newTaskText') acts.canceltask(); else if (k === 'dText') acts.dformclose(); else if (k === 'dFind' && ui.dFind) { ui.dFind = ''; render(); } else { t.blur(); app.focus({ preventScroll: true }); } e.preventDefault(); return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (k === 'draft' && !e.shiftKey) { e.preventDefault(); acts.send(); }
    else if (k === 'newTaskText') { e.preventDefault(); acts.addtask(); }
    else if (k === 'dText' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); acts.dformsend(); }
  }
  function palKey(e) {
    const hits = palHits();
    if (e.key === 'Escape') { e.preventDefault(); acts.palclose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ui.pal.i = (ui.pal.i + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length); const l = app.querySelector('.pal-l'); l.innerHTML = palList(); cache.over = null; reveal(l.querySelector('[aria-selected="true"]')); }
    else if (e.key === 'Enter') { e.preventDefault(); acts.palrun(ui.pal.i); }
    else if (e.key === 'Tab') e.preventDefault();
  }
  const onKey = (e) => {
    app.toggleAttribute('data-kbd', true);
    const t = e.target, code = e.code;
    if ((e.metaKey || e.ctrlKey) && code === 'KeyK') { e.preventDefault(); ui.pal ? acts.palclose() : acts.pal(); return; }
    if (ui.pal) { palKey(e); return; }
    if (ui.sheet) { if (e.key === 'Escape') acts.sheetclose(); return; }
    if (typingIn(t)) { fieldKey(e, t); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const onControl = t.closest('button, a, label, input');
    const hit = (fn) => { e.preventDefault(); fn(); };
    // Letters are read by position, so they work on the Russian layout too.
    if (code === 'KeyK' && !['questions', 'board', 'designs'].includes(cur.screen)) return hit(acts.pal);
    if (/^Digit[1-5]$/.test(code) && !e.shiftKey) return hit(() => acts.nav(NAV[Number(code.slice(5)) - 1][0]));
    if (code === 'KeyZ' && ui.pending) return hit(acts.undo);
    if (code === 'KeyJ' || code === 'KeyK') return hit(() => moveSel(code === 'KeyJ' ? 1 : -1));
    if (e.key === '?' || code === 'Slash') { if (cur.screen === 'chat') return hit(() => app.querySelector('[data-f="draft"]')?.focus()); if (cur.screen === 'designs') return hit(() => app.querySelector('[data-f="dfind"]')?.focus()); return hit(acts.pal); }
    if (cur.screen === 'home' && e.key === 'Enter' && !onControl) return hit(acts.turn);
    if (cur.screen === 'questions') {
      const q = qById(ui.qSel);
      if (['KeyA', 'KeyB', 'KeyC'].includes(code) && q?.options && !ui.answers[q.id]) { const o = q.options[code.charCodeAt(3) - 65]; if (o) return hit(() => acts.opt(o.id)); }
      if (e.key === 'Enter' && (!onControl || t.type === 'radio') && q && !ui.answers[q.id]) return hit(() => app.querySelector('[data-f="answer"]:not(:disabled)')?.click());
      if (e.key === 'Escape' && narrow() && ui.qOpen) return hit(acts.qback);
    }
    if (cur.screen === 'board') {
      if (code === 'KeyT') return hit(acts.newtask);
      if (e.key === 'Escape' && ui.taskOpen) return hit(acts.taskclose);
    }
    if (cur.screen === 'designs') {
      if (code === 'KeyB') return hit(acts.flip);
      if (code === 'KeyD') return hit(acts.dmarks);
      if (code === 'KeyM') return hit(() => { const order = narrow() ? ['mac', 'phone'] : ['mac', 'phone', 'both']; const now = ui.dDev ?? (narrow() ? 'phone' : 'mac'); acts.ddev(order[(order.indexOf(now) + 1) % order.length]); });
      if (code === 'KeyI' && bp() === 's') return hit(acts.dinfo);
      if (code === 'KeyN') return hit(acts.dnext);
      // No decision by one key: A only moves focus to the button.
      if (code === 'KeyA') return hit(() => app.querySelector('[data-f="approve"]')?.focus());
      if (code === 'KeyR' && app.querySelector('[data-f="dreject"]')) return hit(() => acts.dform('reject'));
      if (code === 'KeyC' && app.querySelector('[data-f="dcomment"]')) return hit(() => acts.dform('comment'));
      if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) return hit(() => moveSel(e.key === 'ArrowRight' ? 1 : -1));
      if (e.key === 'Escape') { if (ui.dInfo && bp() === 's') return hit(acts.dinfo); if (narrow() && ui.dOpen) return hit(acts.dback); }
    }
  };
  const onDown = (e) => {
    app.removeAttribute('data-kbd');
    // Press and hold the picture to look at «Было»; release to return.
    const s = e.target.closest?.('[data-peek]'), stage = s?.closest('.stage');
    if (!stage || stage.dataset.mode !== 'now' || !stage.querySelector('.lay.was')) return;
    const t = later(() => { stage.dataset.mode = 'was'; stage.dataset.peek = ''; say('Было'); }, 180);
    const up = () => { clearTimeout(t); if ('peek' in stage.dataset) { delete stage.dataset.peek; stage.dataset.mode = 'now'; say('Стало'); } for (const n of ['pointerup', 'pointercancel', 'pointerleave']) s.removeEventListener(n, up); };
    for (const n of ['pointerup', 'pointercancel', 'pointerleave']) s.addEventListener(n, up);
  };
  // Pointing at a change lights its mark in the picture.
  const onHot = (e) => { const m = e.target.closest?.('[data-mark]'); const st = app.querySelector('.stage'); if (st) { if (m && e.type !== 'focusout' && e.type !== 'mouseout') st.dataset.hot = m.dataset.mark; else delete st.dataset.hot; } };
  app.addEventListener('click', onClick); app.addEventListener('change', onChange); app.addEventListener('input', onInput);
  app.addEventListener('keydown', onKey); app.addEventListener('pointerdown', onDown);
  for (const n of ['mouseover', 'mouseout', 'focusin', 'focusout']) app.addEventListener(n, onHot);
  const ro = new ResizeObserver(() => { const b = bp(); if (b !== lastBp) { lastBp = b; render(); } });
  ro.observe(app);

  reset(); render();
  return {
    set(patch) {
      const scene = patch.scene !== undefined && patch.scene !== cur.scene, screen = patch.screen !== undefined && patch.screen !== cur.screen;
      cur = { ...cur, ...patch };
      if (scene) { timers.forEach(clearTimeout); timers.clear(); reset(); seen = {}; }
      if (screen) { ui.pal = null; ui.sheet = false; ui.toEnd = true; fx('.work', 'fx-in'); }
      lastBp = bp(); render();
    },
    destroy() { timers.forEach(clearTimeout); ro.disconnect(); app.remove(); },
  };
}
