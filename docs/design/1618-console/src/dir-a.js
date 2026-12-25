/** Direction A, «Разговор»: the PM conversation is the home; a stage beside it shows what the talk is about. */
import { NOW, project, projects, team, questions, designs, tasks, runs, chat, chatPrompts, chatWait, chatReply, chatFail } from './content.js';
import { shot } from './shots.js';

export const meta = { id: 'a', name: 'Разговор', line: 'Разговор с PM всегда рядом; сцена показывает то, о чём идёт речь.' };

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, [one, few, many]) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const waitsFor = (age) => (age === 'вчера' ? 'ждёт со вчера' : `ждёт ${age}`);
const TIME = NOW.split(', ')[1];
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
/** Light markdown: paragraphs, «- » lists and **bold**. Escapes first. */
const md = (text) => text.split('\n\n').map((block) => {
  const lines = block.split('\n');
  return lines.every((l) => l.startsWith('- ')) ? `<ul>${lines.map((l) => `<li>${bold(l.slice(2))}</li>`).join('')}</ul>` : `<p>${bold(block)}</p>`;
}).join('');

// One icon set: 24 px grid, 1.7 stroke, round caps. `.f` marks a filled part.
const ICON = {
  today: '<circle cx="12" cy="12" r="3.8"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M6 18l1.4-1.4M16.6 7.4L18 6"/>',
  talk: '<path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V16a2.5 2.5 0 0 1-2-2.5z"/>',
  flag: '<path d="M6.5 20.5v-16M6.5 5h10.5l-2.2 4 2.2 4H6.5"/>',
  board: '<rect x="4" y="4.5" width="4.4" height="15" rx="1.6"/><rect x="9.8" y="4.5" width="4.4" height="9" rx="1.6"/><rect x="15.6" y="4.5" width="4.4" height="12" rx="1.6"/>',
  designs: '<rect x="3" y="5" width="11.5" height="8.5" rx="2"/><path d="M6 17h5.5"/><rect x="16" y="8" width="5" height="11" rx="1.6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M6 9.5l6 6 6-6"/>',
  undo: '<path d="M8 6L4 10l4 4M4 10h10a5 5 0 0 1 0 10h-3"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 4.5l8.5 14.5h-17zM12 10.5v3.5"/><circle class="f" cx="12" cy="16.6" r="1"/>',
  fail: '<circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6"/>',
  okc: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l2.8 2.8L16 9.5"/>',
  live: '<circle cx="12" cy="12" r="8.5"/><circle class="f" cx="12" cy="12" r="3.2"/>',
  mac: '<rect x="3" y="5" width="18" height="11.5" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  wipe: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M12 3v18M8.5 10.5l-2 1.5 2 1.5M15.5 10.5l2 1.5-2 1.5"/>',
  side: '<rect x="3.5" y="5.5" width="7.5" height="13" rx="2"/><rect x="13" y="5.5" width="7.5" height="13" rx="2"/>',
  expand: '<path d="M4.5 9.5v-5h5M19.5 14.5v5h-5M4.5 4.5L10 10M19.5 19.5L14 14"/>',
  shrink: '<path d="M10 5v5H5M14 19v-5h5M10 10L4.5 4.5M14 14l5.5 5.5"/>',
  pen: '<path d="M5 19l1-4L16.5 4.5l3 3L9 18zM14 7l3 3"/>',
  person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-3.6 3.4-5.5 7-5.5s6.4 1.9 7 5.5"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v10M14.6 9.6c-.5-.8-1.4-1.2-2.6-1.2-1.5 0-2.5.7-2.5 1.8 0 2.5 5.2 1.1 5.2 3.6 0 1.1-1 1.8-2.7 1.8-1.2 0-2.2-.5-2.7-1.3"/>',
  ship: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/>',
  pr: '<circle cx="7" cy="6" r="2.2"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="18" r="2.2"/><path d="M7 8.2v7.6M17 15.8V12a4 4 0 0 0-4-4h-1.5"/>',
  retry: '<path d="M19 12a7 7 0 1 1-2.2-5.1M19 4.5v4h-4"/>',
  choice: '<path d="M12 20v-7M12 13L6.5 7.5M12 13l5.5-5.5M6.5 11V7.5H10M17.5 11V7.5H14"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  play: '<path d="M8 5.5l10 6.5-10 6.5z"/>',
};
const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
const KIND = { decision: ['choice', 'Решение'], design: ['designs', 'Дизайн'], action: ['person', 'Ваше действие'], release: ['ship', 'Выпуск'] };
const NAV = [['home', 'today', 'Сегодня'], ['chat', 'talk', 'Разговор'], ['questions', 'flag', 'Ждут вас'], ['board', 'board', 'Доска'], ['designs', 'designs', 'Дизайны']];
const LANES = [['blocked', 'Ждут вас', 'flag'], ['doing', 'В работе', 'live'], ['review', 'Ревью', 'pr'], ['next', 'Дальше', 'right'], ['done', 'Готово', 'okc']];
const DSTATE = { waits: 'Ждёт вас', working: 'Дизайнер ещё рисует', merged: 'Принят', nopics: 'Экранов пока нет' };
const sk = (w, h, r = 8) => `<i class="sk" style="width:${w};height:${h}px;border-radius:${r}px"></i>`;
const ava = (cls = '') => `<span class="ava ${cls}" aria-hidden="true">PM</span>`;
const btn = (act, label, { arg = '', cls = 'quiet', ic = '', attrs = '' } = {}) => `<button type="${act ? 'button' : 'submit'}" class="btn ${cls}" data-act="${act}" data-arg="${esc(arg)}" ${attrs}>${ic ? icon(ic) : ''}<span>${label}</span></button>`;

export function mount(root, state) {
  let cur = { ...state };
  const app = document.createElement('div');
  app.className = 'app';
  app.innerHTML = '<nav class="rail" aria-label="Разделы"></nav><section class="talk" aria-label="Разговор с PM"></section><main class="stage"></main><div class="toast-slot" aria-live="polite"></div>';
  root.append(app);
  const [rail, talk, stage, toastSlot] = app.children;
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const moving = () => cur.motion !== 'off';
  const narrow = () => app.clientWidth < 900;
  let ui;

  // ---------- state ----------
  function reset() {
    const empty = cur.scene === 'empty';
    ui = {
      thread: empty ? [] : chat.map((m, i) => ({ ...m, key: i })), wait: null, draft: '', seq: 100,
      answers: {}, pending: null, opt: {}, own: null, scope: 'project',
      qSel: questions[0].id, qOpen: false,
      dSel: designs[0].key, dMode: 'wipe', dDev: null, dMore: false, dChanges: false, dNotes: {}, big: false,
      taskOpen: null, runOpen: null, doneOpen: false, paused: false, retrying: false,
      focus: null,
    };
    const last = [...ui.thread].reverse().find((m) => m.card);
    if (last) ui.focus = { type: last.card.type, id: String(last.card.id) };
    if (cur.scene === 'error') {
      ui.thread.push({ from: 'you', at: '14:31', text: chatPrompts[0], key: 99, status: 'sent' });
      ui.wait = { state: 'failed' };
    }
  }
  const qList = () => (cur.scene === 'empty' ? [] : questions);
  const waiting = () => qList().filter((q) => !ui.answers[q.id]);
  const shown = () => qList().filter((q) => !ui.answers[q.id]?.sent);
  const dList = () => (cur.scene === 'empty' ? [] : designs);
  const dWaits = (d) => d.state === 'waits' && !ui.answers[d.issue];
  const dWaiting = () => dList().filter(dWaits);
  const qById = (id) => questions.find((q) => q.id === Number(id));
  const dByKey = (key) => designs.find((d) => d.key === key);

  // ---------- rail ----------
  function renderRail() {
    const n = waiting().length;
    rail.innerHTML = `<button type="button" class="proj" data-act="nav" data-arg="home" aria-label="Проект ${esc(project.name)}: на главную"><span class="proj-m" aria-hidden="true">${esc(project.name[0])}</span><span class="proj-n">${esc(project.name)}</span></button>
      <ul class="rail-l">${NAV.map(([id, ic, label]) => `<li><button type="button" class="tab" data-act="nav" data-arg="${id}" ${cur.screen === id ? 'aria-current="page"' : ''}>
        <span class="tab-i">${icon(ic)}${id === 'questions' && n ? `<b class="count" aria-hidden="true">${n}</b>` : ''}</span><span class="tab-t">${label}</span>${id === 'questions' && n ? `<span class="vh">: ${n}</span>` : ''}</button></li>`).join('')}</ul>`;
  }

  // ---------- talk ----------
  function objCard(card) {
    const onStage = cur.screen === 'chat' && ui.focus && ui.focus.type === card.type && ui.focus.id === String(card.id);
    if (card.type === 'question') {
      const q = qById(card.id); const a = ui.answers[q.id];
      return `<button type="button" class="obj" data-act="obj" data-arg="question:${q.id}" ${onStage ? 'data-on' : ''}>
        <span class="obj-k">${icon(KIND[q.kind][0])}</span><span class="obj-b"><span class="obj-t">${esc(q.title)}</span>
        <span class="obj-m">${a ? `${icon('check')}Вы ответили: ${esc(a.label)}` : `${icon('flag')}Ждёт вас · держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}`}</span></span>${icon('right', 'obj-go')}</button>`;
    }
    const d = dByKey(String(card.id)); const a = ui.answers[d.issue];
    return `<button type="button" class="obj thumbed" data-act="obj" data-arg="design:${d.key}" ${onStage ? 'data-on' : ''}>
      <span class="obj-p" aria-hidden="true">${shot(d.key, 'now', 'mac') ?? ''}</span><span class="obj-b"><span class="obj-t">${esc(d.title)}</span>
      <span class="obj-m">${a ? `${icon('check')}${esc(a.label)}` : `${icon('flag')}Дизайн ждёт вас · было и стало`}</span></span>${icon('right', 'obj-go')}</button>`;
  }
  function message(m) {
    const fresh = m.fresh ? ' fresh' : '';
    if (m.from === 'note') return `<p class="note${fresh}">${icon('check')}<span>${esc(m.text)}</span></p>`;
    if (m.from === 'you') {
      const meta = m.status === 'sending' ? 'Отправляем…' : m.status === 'failed' ? 'Ответа нет' : `${m.at}${m.status === 'sent' ? ` ${icon('check', 'sent')}<span class="vh">Отправлено</span>` : ''}`;
      return `<article class="msg me${fresh}${m.status === 'sending' ? ' dim' : ''}"><h3 class="vh">Вы, ${m.at}</h3><div class="bub">${esc(m.text)}</div><p class="meta">${meta}</p></article>`;
    }
    return `<article class="msg pm${fresh}">${ava()}<div class="msg-b"><h3 class="who">PM <span>${m.at}${m.took ? ` · ответил за ${esc(m.took)}` : ''}</span></h3>
      <div class="txt">${m.md ? md(m.text) : `<p>${esc(m.text)}</p>`}</div>${m.card ? objCard(m.card) : ''}</div></article>`;
  }
  function waitLine() {
    const w = ui.wait; if (!w || w.state === 'sending') return '';
    if (w.state === 'failed') return `<div class="wait bad">${icon('alert')}<p>${esc(chatFail.text)}</p>${btn('retry', esc(chatFail.action), { ic: 'retry' })}</div>`;
    const step = chatWait.find((s) => s.state === w.state);
    return w.state === 'working'
      ? `<div class="wait work">${ava('sm beat')}<p>${esc(step.text)}<span class="secs" aria-hidden="true"> · ${w.secs ?? 0} с</span></p></div>`
      : `<div class="wait">${icon('clock')}<p>${esc(step.text)}</p></div>`;
  }
  function renderThread() {
    const log = talk.querySelector('.log'); if (!log) return;
    log.innerHTML = ui.thread.length
      ? `<p class="day">Сегодня</p>${ui.thread.map(message).join('')}`
      : `<div class="hello">${ava('lg')}<h2>Напишите PM, что нужно</h2><p>Задачу, вопрос или идею. PM ответит здесь и покажет рядом то, о чём пойдёт речь.</p></div>`;
    ui.thread.forEach((m) => { m.fresh = false; });
    talk.querySelector('.wait-slot').innerHTML = waitLine();
    const sc = talk.querySelector('.scroll'); sc.scrollTop = sc.scrollHeight;
  }
  function renderChips() {
    const slot = talk.querySelector('.chips'); if (!slot) return;
    const busy = ui.wait && ui.wait.state !== 'failed';
    slot.innerHTML = busy || ui.draft ? '' : chatPrompts.map((p, i) => `<button type="button" class="chip" data-act="prompt" data-arg="${i}">${esc(p)}</button>`).join('');
  }
  function renderTalk() {
    const off = cur.scene === 'error';
    const head = `<header class="talk-h">${ava('lg')}<div><h2>PM проекта ${esc(project.name)}</h2>
      <p class="${off ? 'bad' : ''}">${off ? `${icon('alert')}Mac mini не на связи` : `<span class="dot on" aria-hidden="true"></span>${esc(team[0].doing)} · ${esc(project.runner)}`}</p></div></header>`;
    if (cur.scene === 'loading') {
      talk.innerHTML = `${head}<div class="scroll" aria-busy="true"><span class="vh">Загружаем разговор</span><div class="log sks">
        <div class="sk-me">${sk('46%', 44, 20)}</div><div class="sk-pm">${sk('32px', 32, 16)}<div>${sk('78%', 14)}${sk('92%', 14)}${sk('60%', 14)}${sk('100%', 64, 14)}</div></div>
        <div class="sk-me">${sk('34%', 44, 20)}</div><div class="sk-pm">${sk('32px', 32, 16)}<div>${sk('84%', 14)}${sk('52%', 14)}</div></div></div></div>
        <div class="composer">${sk('100%', 52, 26)}</div>`;
      return;
    }
    talk.innerHTML = `${head}<div class="scroll" tabindex="-1"><div class="log" role="log" aria-live="polite" aria-label="Сообщения"></div><div class="wait-slot" role="status"></div></div>
      <div class="composer"><div class="chips" data-scroll-x></div>
      <form class="field" data-form="send"><label class="vh" for="a-msg">Сообщение для PM</label>
        <textarea id="a-msg" rows="1" placeholder="Написать PM…" data-in="draft">${esc(ui.draft)}</textarea>
        <button type="submit" class="send" aria-label="Отправить" ${ui.draft.trim() ? '' : 'disabled'}>${icon('up')}</button></form></div>`;
    renderThread(); renderChips();
  }
  function setWait(w) { ui.wait = w; const slot = talk.querySelector('.wait-slot'); if (slot) { slot.innerHTML = waitLine(); const sc = talk.querySelector('.scroll'); sc.scrollTop = sc.scrollHeight; } renderChips(); }
  /** Optimistic send, then the console's real states one after another, then the reply (or the failure). */
  function send(text, again = false) {
    text = text.trim(); if (!text || (ui.wait && ui.wait.state !== 'failed')) return;
    const fails = cur.scene === 'error';
    let mine = ui.thread.find((m) => m.status === 'failed');
    if (again && mine) mine.status = 'sent';
    else { mine = { from: 'you', at: TIME, text, key: ui.seq++, status: 'sending', fresh: true }; ui.thread.push(mine); }
    ui.draft = ''; const field = talk.querySelector('textarea'); if (field) { field.value = ''; grow(field); talk.querySelector('.send').disabled = true; }
    ui.wait = { state: again ? 'queued' : 'sending' }; renderThread(); renderChips();
    const [sending, queued, working] = chatWait;
    const toWorking = () => {
      if (fails) { mine.status = 'failed'; ui.wait = { state: 'failed' }; renderThread(); renderChips(); return; }
      setWait({ state: 'working', secs: 0 });
      const beat = setInterval(() => { if (ui.wait?.state !== 'working') return clearInterval(beat); ui.wait.secs++; const s = talk.querySelector('.secs'); if (s) s.textContent = ` · ${ui.wait.secs} с`; }, 1000);
      timers.add(beat);
      later(() => {
        clearInterval(beat); ui.wait = null;
        ui.thread.push({ from: 'pm', at: TIME, took: `${Math.round(working.ms / 1000)} с`, text: chatReply, card: { type: 'question', id: 219 }, key: ui.seq++, fresh: true });
        renderThread(); renderChips();
      }, working.ms);
    };
    const toQueued = () => {
      mine.status = 'sent';
      const el = talk.querySelector('.msg.me.dim'); // settle in place so that the bubble fades to full strength
      if (el) { el.classList.remove('dim'); el.querySelector('.meta').innerHTML = `${mine.at} ${icon('check', 'sent draw')}<span class="vh">Отправлено</span>`; }
      setWait({ state: 'queued' }); later(toWorking, queued.ms);
    };
    if (again) later(toWorking, queued.ms); else later(toQueued, sending.ms);
  }
  const grow = (field) => { field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight, 160)}px`; };
  function ask(text) {
    ui.draft = text;
    if (narrow() && cur.screen !== 'chat') go('chat'); else renderTalk();
    const field = talk.querySelector('textarea'); if (field) { grow(field); field.focus(); field.setSelectionRange(text.length, text.length); }
  }

  // ---------- stage: shared pieces ----------
  const head = (title, sub = '', side = '') => `<header class="st-h"><div><h1 tabindex="-1">${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${side ? `<div class="st-side">${side}</div>` : ''}</header>`;
  const hollow = (ic, title, text, action = '') => `<div class="hollow">${icon(ic, 'xl')}<h2>${title}</h2><p>${text}</p>${action}</div>`;
  const failed = (what) => `<div class="hollow bad" role="alert">${icon('alert', 'xl')}<h2>Не удалось загрузить ${what}</h2><p>Нет связи с консолью. Ничего не потеряно: попробуйте ещё раз.</p>${btn('reload', 'Повторить', { ic: 'retry', cls: 'line' })}</div>`;
  const skeleton = (kind) => `<div class="pad sks" aria-busy="true"><span class="vh">Загружаем</span>${sk('min(340px,70%)', 34)}${sk('min(520px,90%)', 16)}
    ${kind === 'designs' ? `<div class="sk-row">${sk('180px', 44, 22)}${sk('180px', 44, 22)}</div>${sk('100%', 420, 16)}`
      : kind === 'board' ? [3, 2, 2, 3].map((n) => `<div class="sk-lane">${sk('90px', 16)}<div>${Array.from({ length: n }, () => sk('100%', 76, 14)).join('')}</div></div>`).join('')
      : `<div class="sk-two"><div>${Array.from({ length: 5 }, () => sk('100%', 64, 14)).join('')}</div><div>${sk('70%', 28)}${sk('100%', 16)}${sk('92%', 16)}${sk('100%', 60, 14)}${sk('100%', 60, 14)}${sk('180px', 48, 24)}</div></div>`}</div>`;
  const teamNow = () => `<ul class="team">${team.map((t) => { const liveNow = t.live && !ui.paused;
    return `<li><span class="role">${esc(t.role)}</span><span class="doing">${liveNow ? '<span class="dot on beat" aria-hidden="true"></span>' : ''}${esc(ui.paused && t.live ? 'На паузе' : t.doing)}${liveNow ? '<span class="vh">, работает сейчас</span>' : ''}</span></li>`; }).join('')}</ul>`;
  const progress = () => `<div class="goal"><p><b>${project.done} из ${project.total}</b> задач к цели</p><div class="bar" role="img" aria-label="Готово ${project.done} из ${project.total}"><i style="width:${(project.done / project.total) * 100}%"></i></div><p class="sub">${esc(project.goal)} · демо ${esc(project.demo)}, ${esc(project.demoIn)}</p></div>`;
  const qRow = (q, i, act = 'q-sel') => {
    const a = ui.answers[q.id];
    return `<li class="row-w" data-row="${q.id}" style="--i:${i}"><button type="button" class="q-row${a ? ' answered' : ''}" data-act="${act}" data-arg="${q.id}" ${act === 'q-sel' && ui.qSel === q.id ? 'aria-current="true"' : ''}>
      <span class="q-k">${icon(a ? 'check' : KIND[q.kind][0])}</span><span class="q-b"><span class="q-t">${esc(q.title)}</span>
      <span class="q-m">${a ? `Ответ: ${esc(a.label)}` : `${KIND[q.kind][1]} · ${waitsFor(q.age)}${q.blocks ? ` · держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}` : ''}`}</span></span></button></li>`;
  };

  // ---------- stage: home ----------
  function homeStage() {
    const list = waiting(); const n = list.length;
    const title = n ? `Вас ${plural(n, ['ждёт', 'ждут', 'ждут'])} ${n} ${plural(n, ['решение', 'решения', 'решений'])}` : 'Сейчас вас ничего не ждёт';
    const first = list[0];
    const lead = first ? `<section class="lead" data-land><div class="lead-q"><p class="lead-k">${icon('flag')}Начните с этого${first.blocks ? `: держит ${first.blocks} ${plural(first.blocks, ['задачу', 'задачи', 'задач'])}` : ''}</p>
      <h2>${esc(first.title)}</h2>${btn('q-open', 'Решить сейчас', { arg: first.id, cls: 'main', ic: 'right' })}</div>
      <div class="lead-a">${first.advice ? `<p class="lead-pm">${ava('sm')}<b>Совет команды</b></p><p>${esc(first.advice)}</p>` : `<p>${esc(first.body)}</p>`}
        <p class="sub">${KIND[first.kind][1]} #${first.id} · ${waitsFor(first.age)}${first.cost ? ` · ${esc(first.cost.toLowerCase())}` : ''}</p></div></section>` : '';
    const rest = list.slice(1);
    const empty = cur.scene === 'empty';
    return `<div class="pad home">${head(title, `${esc(NOW)} · ${esc(project.name)}`)}
      <div class="cols"><div class="col-main">${lead}
        ${rest.length ? `<section><h2 class="h">Потом</h2><ul class="rows settle">${rest.map((q, i) => qRow(q, i, 'q-open')).join('')}</ul></section>` : ''}
        ${n ? '' : hollow('okc', empty ? 'Команда ещё не начинала' : 'Всё решено', empty ? 'Расскажите PM о цели проекта: он предложит первый спринт, а вопросы к вам появятся здесь.' : 'Команда работает сама. Когда понадобится ваше решение, оно появится здесь и в разговоре.', btn('ask', 'Написать PM', { arg: empty ? 'Хочу начать проект. С чего начнём?' : chatPrompts[0], cls: 'line', ic: 'talk' }))}
      </div><aside class="col-side" aria-label="Коротко о проекте">
        ${empty ? '' : `<section><h2 class="h">Команда сейчас</h2>${teamNow()}</section>
        <section><h2 class="h">${esc(project.sprint)}</h2>${progress()}
          <ul class="facts"><li class="bad">${icon('fail')}<span>CI: ${esc(project.ci)}</span></li><li>${icon('okc')}<span>${esc(project.runner)}</span></li><li>${icon('clock')}<span>Лимит: ${esc(project.limit)}</span></li><li>${icon('coin')}<span>${esc(project.cost)}</span></li></ul>
          ${btn('nav', 'Открыть доску', { arg: 'board', ic: 'board' })}</section>`}
        <section><h2 class="h">Другие проекты</h2><ul class="others">${projects.filter((p) => p.name !== project.name).map((p) => `<li><b>${esc(p.name)}</b><span>${esc(p.state)} · ${esc(p.line)}</span></li>`).join('')}</ul></section>
      </aside></div></div>`;
  }

  // ---------- stage: questions ----------
  function receipt(q, a) {
    const next = waiting()[0];
    return `<div class="receipt" data-land><span class="tick">${icon('check')}</span><h2 tabindex="-1">Ответ: ${esc(a.label)}</h2><p class="rc-q">${esc(q.title)}</p>
      <p class="rc-s">${a.sent ? `Отправлено команде в ${TIME}.` : `<span>Отправим через <span data-left>${ui.pending?.left ?? 0}</span> с.</span>${btn('undo', 'Отменить', { ic: 'undo' })}`}</p>
      ${next ? btn(cur.screen === 'chat' ? 'obj' : 'q-sel', `Дальше: ${esc(cut(next.title, 46))}`, { arg: cur.screen === 'chat' ? `question:${next.id}` : next.id, cls: 'line', ic: 'right' }) : '<p class="rc-s">Больше вас ничего не ждёт.</p>'}</div>`;
  }
  function questionDetail(q) {
    const a = ui.answers[q.id]; if (a) return receipt(q, a);
    const [ic, kind] = KIND[q.kind]; const ownOpen = ui.own === q.id;
    let body = ''; let actions = '';
    if (q.kind === 'decision') {
      const sel = q.options.find((o) => o.id === ui.opt[q.id]); const adv = q.options.find((o) => o.advised);
      body = `<fieldset class="opts"><legend class="vh">Варианты ответа</legend>${q.options.map((o) => `<label class="opt"><input type="radio" name="opt-${q.id}" value="${o.id}" data-chg="q-opt" data-arg="${q.id}" ${sel === o ? 'checked' : ''}>
        <span class="opt-r" aria-hidden="true"></span><span class="opt-t"><b>${esc(o.label)}</b><span>${esc(o.note)}</span></span>${o.advised ? `<span class="adv">${icon('check')}Совет команды</span>` : ''}</label>`).join('')}</fieldset>`;
      const pick = sel ?? adv;
      actions = btn('q-answer', `${sel ? 'Ответить' : 'Согласиться'}: ${esc(pick.label)}`, { arg: pick.label, cls: 'main', ic: 'check' });
    } else if (q.kind === 'design') {
      const d = dByKey(q.design);
      body = `<button type="button" class="q-pic" data-act="obj" data-arg="design:${d.key}"><span aria-hidden="true">${shot(d.key, 'now', 'mac')}</span><span class="q-pic-t">${icon('wipe')}Сравнить было и стало</span></button>`;
      actions = btn('q-answer', 'Утвердить', { arg: 'Дизайн утверждён', cls: 'main', ic: 'check' }) + btn('q-own', 'Нужны правки', { arg: q.id, cls: 'line', ic: 'pen' });
    } else if (q.kind === 'action') {
      actions = btn('q-answer', 'Готово, сделано', { arg: 'Сделано', cls: 'main', ic: 'check' });
    } else {
      actions = btn('q-answer', 'Выпускать', { arg: 'Выпускать', cls: 'main', ic: 'ship' }) + btn('q-answer', 'Пока нет', { arg: 'Пока не выпускать', cls: 'line' });
    }
    const facts = [q.blocks ? `${icon('flag')}Держит ${q.blocks} ${plural(q.blocks, ['задачу', 'задачи', 'задач'])}` : '', `${icon('clock')}${waitsFor(q.age).replace('ждёт', 'Ждёт')}`, q.cost ? `${icon('coin')}${esc(q.cost)}` : ''].filter(Boolean);
    return `<article class="qd" data-land><div class="qd-main"><p class="qd-k">${icon(ic)}${kind}${q.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}<span class="num">#${q.id}</span></p>
      <h2 class="qd-t${q.title.length > 90 ? ' long' : ''}" tabindex="-1">${esc(q.title)}</h2><p class="qd-b">${esc(q.body)}</p>${body}
      ${ownOpen ? `<form class="own" data-form="q-own"><label for="a-own">${q.kind === 'design' ? 'Что поправить' : 'Ответ своими словами'}</label><textarea id="a-own" rows="2" data-in="own"></textarea>
        <div class="acts">${btn('', q.kind === 'design' ? 'Отправить правки' : 'Отправить ответ', { cls: 'main' })}${btn('q-own', 'Отмена', { arg: q.id })}</div></form>`
        : `<div class="acts">${actions}${q.kind === 'design' ? '' : btn('q-own', 'Ответить иначе', { arg: q.id, ic: 'pen' })}</div>`}</div>
      <div class="qd-side">${q.advice ? `<div class="advice">${ava('sm')}<p><b>Совет команды.</b> ${esc(q.advice)}</p></div>` : ''}
      <ul class="qd-f">${facts.map((f) => `<li>${f}</li>`).join('')}</ul></div></article>`;
  }
  function questionsStage() {
    const list = shown(); const n = waiting().length;
    const scope = `<div class="seg" role="group" aria-label="Чьи вопросы">${[['project', project.name, n], ['all', 'Все проекты', n]].map(([id, label, c]) => `<button type="button" data-act="scope" data-arg="${id}" aria-pressed="${ui.scope === id}">${esc(label)} <b>${c}</b></button>`).join('')}</div>`;
    if (!qList().length) return `<div class="pad">${head('Ждут вас', 'Решения, дизайны и действия, без которых команда не может идти дальше', scope)}${hollow('okc', 'Вас ничего не ждёт', 'Когда команде понадобится ваше решение, оно появится здесь и в разговоре с PM.', btn('ask', 'Спросить PM, что в работе', { arg: 'Что сейчас в работе?', cls: 'line', ic: 'talk' }))}</div>`;
    const sel = list.find((q) => q.id === ui.qSel) ?? waiting()[0];
    const pos = sel ? list.indexOf(sel) + 1 : 0;
    const others = ui.scope === 'all' ? projects.filter((p) => p.name !== project.name).map((p) => `<li class="grp">${esc(p.name)}</li><li class="quiet-row">${esc(p.state)}: ничего не ждёт</li>`).join('') : '';
    return `<div class="pad qs" data-open="${ui.qOpen}">${head('Ждут вас', n ? `${n} ${plural(n, ['решение', 'решения', 'решений'])} · сначала то, что держит задачи` : 'Всё решено', scope)}
      <div class="q-two"><nav class="q-list" aria-label="Список вопросов"><ul class="rows settle">${ui.scope === 'all' && list.length ? `<li class="grp">${esc(project.name)}</li>` : ''}${list.map((q, i) => qRow(q, i)).join('')}${others}</ul></nav>
      <div class="q-detail"><button type="button" class="back" data-act="q-back">${icon('left')}<span>Все вопросы${pos ? ` · ${pos} из ${list.length}` : ''}</span></button>
        ${sel ? questionDetail(sel) : hollow('okc', 'Всё решено', 'Ответы ушли команде. Новые вопросы появятся здесь и в разговоре.', btn('nav', 'Посмотреть доску', { arg: 'board', cls: 'line', ic: 'board' }))}</div></div></div>`;
  }

  // ---------- stage: designs ----------
  /** Before/after as a wipe: an invisible range input gives pointer, touch and keyboard at once. */
  const DEV = { mac: 'Mac', phone: 'iPhone' };
  /** Which device the viewer opens on: the phone shows the phone, a wide stage shows both. */
  const autoDev = () => (narrow() ? 'phone' : stage.clientWidth >= 1100 ? 'both' : 'mac');
  const wipe = (d, dev) => `<figure class="shot ${dev}"><figcaption><span>Было</span><b>${DEV[dev]}</b><span>Стало</span></figcaption>
    <div class="cmp" style="--p:50%"><div class="cmp-now">${shot(d.key, 'now', dev)}</div><div class="cmp-was">${shot(d.key, 'was', dev)}</div><span class="cmp-bar" aria-hidden="true"><i>${icon('wipe')}</i></span>
    <input type="range" min="0" max="100" value="50" step="2" data-in="wipe" aria-label="Шторка, ${DEV[dev]}: слева было, справа стало"></div></figure>`;
  const still = (d, when, dev, label) => `<figure class="shot ${dev}"><figcaption><span>${label}</span></figcaption><div class="pic">${shot(d.key, when, dev)}</div></figure>`;
  function canvas(d) {
    const hasWas = Boolean(shot(d.key, 'was', 'mac'));
    const auto = autoDev();
    const dev = ui.dDev ?? auto; const devs = dev === 'both' ? ['mac', 'phone'] : [dev];
    const name = DEV;
    if (!hasWas) return `<div class="desk ${dev}" data-land>${devs.map((v) => still(d, 'now', v, `Новый экран · ${name[v]}`)).join('')}</div><p class="hint">${icon('designs')}Это новый экран: сравнивать не с чем, показываем как есть.</p>`;
    if (ui.dMode === 'side') return `<div class="desk side ${dev}" data-land>${devs.map((v) => `<div class="pair ${v}">${still(d, 'was', v, `Было · ${name[v]}`)}${still(d, 'now', v, `Стало · ${name[v]}`)}</div>`).join('')}</div>`;
    return `<div class="desk ${dev}" data-land>${devs.map((v) => wipe(d, v)).join('')}</div><p class="hint">Тяните шторку или двигайте её стрелками ← →. Home — только «Стало», End — только «Было».</p>`;
  }
  function designTools(d) {
    const hasWas = Boolean(shot(d.key, 'was', 'mac'));
    const seg = (act, items, on) => `<div class="seg" role="group">${items.map(([id, ic, label]) => `<button type="button" data-act="${act}" data-arg="${id}" aria-pressed="${on === id}">${icon(ic)}<span>${label}</span></button>`).join('')}</div>`;
    const auto = autoDev();
    return `<div class="tools">${hasWas ? seg('d-mode', [['wipe', 'wipe', 'Шторка'], ['side', 'side', 'Рядом']], ui.dMode) : ''}
      ${seg('d-dev', [['mac', 'mac', 'Mac'], ['phone', 'phone', 'iPhone'], ['both', 'designs', 'Оба']], ui.dDev ?? auto)}
      <button type="button" class="btn quiet big-t" data-act="d-big" aria-pressed="${ui.big}">${icon(ui.big ? 'shrink' : 'expand')}<span>${ui.big ? 'Вернуть разговор' : 'Во всю ширину'}</span></button></div>`;
  }
  function designBar(d) {
    const a = ui.answers[d.issue]; const next = dWaiting().find((x) => x.key !== d.key);
    const onward = next ? btn('d-sel', `Дальше<span class="more">: ${esc(cut(next.title, 30))}</span>`, { arg: next.key, ic: 'right', attrs: `aria-label="Дальше: ${esc(next.title)}"` }) : '';
    if (a) return `<div class="bar-a done"><p>${icon('check')}<b>${esc(a.label)}</b></p>${onward}</div>`;
    if (d.state === 'waits') return ui.dChanges
      ? `<form class="bar-a form" data-form="d-changes"><label for="a-chg">Что поправить</label><textarea id="a-chg" rows="2" data-in="own"></textarea><div class="acts">${btn('', 'Отправить правки', { cls: 'main' })}${btn('d-changes', 'Отмена')}</div></form>`
      : `<div class="bar-a">${btn('d-approve', 'Утвердить', { cls: 'main', ic: 'check' })}${btn('d-changes', 'Нужны правки', { cls: 'line', ic: 'pen' })}<span class="grow"></span>${onward}</div>`;
    const text = d.state === 'working' ? 'Дизайнер ещё рисует. Утвердить можно будет, когда он закончит: PM напишет вам.' : d.state === 'merged' ? `Принят ${esc(d.age)} назад и уже в продукте.` : '';
    return text ? `<div class="bar-a info"><p>${icon(d.state === 'merged' ? 'okc' : 'clock')}${text}</p>${btn('ask', 'Спросить PM', { arg: `Что с дизайном «${d.title}»?`, ic: 'talk' })}</div>` : '';
  }
  function designView(d) {
    const notes = [...d.comments, ...(ui.dNotes[d.key] ?? [])];
    const a = ui.answers[d.issue];
    const state = a ? a.label : DSTATE[d.state];
    const top = `<div class="dv-h"><p class="qd-k${d.state === 'waits' && !a ? '' : ' calm'}">${icon(d.state === 'waits' && !a ? 'flag' : a || d.state === 'merged' ? 'okc' : 'clock')}${esc(state)}${d.isNew ? '<span class="tag">Новый экран</span>' : ''}<span class="num">#${d.issue} · ${d.screens.length ? esc(d.screens.join(', ')) : 'без экранов'}</span></p>
      <h2 tabindex="-1">${esc(d.title)}</h2><p class="why"><b>Зачем.</b> ${esc(d.why)}</p>
      ${d.changes.length ? `<div class="dv-c"><h3 class="h">Что изменилось</h3><ul class="chg">${d.changes.map((c) => `<li>${icon('check')}<span>${esc(c)}</span></li>`).join('')}</ul></div>` : ''}</div>`;
    if (d.state === 'nopics') return `<article class="dv">${top}${hollow('designs', 'Экранов пока нет', `Дизайнер ещё не нарисовал это. Описание того, что будет, — в задаче #${d.issue}. Как только появятся экраны, PM покажет их в разговоре.`, btn('ask', 'Спросить PM, когда будут экраны', { arg: `Когда будут экраны для «${d.title}»?`, cls: 'line', ic: 'talk' }))}</article>`;
    return `<article class="dv">${top}${designTools(d)}${canvas(d)}
      <div class="dv-info"><section><h3 class="h">Обсуждение</h3>${notes.length ? `<ul class="notes">${notes.map((c) => `<li><b>${esc(c.who)}</b><span>${esc(c.text)}</span></li>`).join('')}</ul>` : ''}
          <form class="note-f" data-form="d-note"><label class="vh" for="a-note">Комментарий к дизайну</label><input id="a-note" type="text" placeholder="Комментарий к дизайну…" data-in="note"><button type="submit" class="send sm" aria-label="Добавить комментарий">${icon('up')}</button></form></section></div>
      ${designBar(d)}</article>`;
  }
  function designsStage() {
    const list = dList();
    if (!list.length) return `<div class="pad">${head('Дизайны', 'Экраны до и после: что ждёт вашего слова и что уже принято')}${hollow('designs', 'Дизайнов пока нет', 'Когда дизайнер нарисует первый экран, он появится здесь и в разговоре — с картинками «было» и «стало».', btn('ask', 'Спросить PM про дизайн', { arg: 'Какие экраны дизайнер нарисует первыми?', cls: 'line', ic: 'talk' }))}</div>`;
    const wait = dWaiting(); const rest = list.filter((d) => !dWaits(d));
    const sel = dByKey(ui.dSel) ?? wait[0] ?? list[0];
    const chip = (d, small) => `<button type="button" class="dchip${small ? ' sm' : ''}" data-act="d-sel" data-arg="${d.key}" ${sel === d ? 'aria-current="true"' : ''}>${small ? '' : `<span class="dchip-p" aria-hidden="true">${shot(d.key, 'now', 'mac') ?? ''}</span>`}<span class="dchip-t">${esc(d.title)}</span>${small ? `<span class="dchip-s">${esc(ui.answers[d.issue]?.label ?? DSTATE[d.state])}</span>` : ''}</button>`;
    const side = btn('d-more', `Остальные: ${rest.length}`, { ic: 'down', attrs: `aria-expanded="${ui.dMore}"` });
    return `<div class="pad ds">${head('Дизайны', wait.length ? `${wait.length} ${plural(wait.length, ['ждёт', 'ждут', 'ждут'])} вашего слова` : 'Все дизайны просмотрены', side)}
      <div class="queue">${wait.length ? `<div class="q-wait" data-scroll-x>${wait.map((d) => chip(d)).join('')}</div>` : ''}
        ${ui.dMore || !wait.length ? `<div class="q-rest${ui.dMore ? '' : ' line'}" data-scroll-x>${rest.map((d) => chip(d, true)).join('')}</div>` : ''}</div>
      ${designView(sel)}</div>`;
  }

  // ---------- stage: board ----------
  function taskTile(t) {
    const open = ui.taskOpen === t.id; const answered = ui.answers[t.id];
    let line = '';
    if (t.lane === 'doing') line = `<span class="t-s">${ui.paused ? icon('pause') : '<span class="dot on beat" aria-hidden="true"></span>'}${esc(t.who)} · ${esc(t.step.toLowerCase())} · ${esc(t.since)}</span>`;
    else if (t.ci === 'fail') line = `<span class="t-s bad">${icon('fail')}${esc(t.note)}</span>`;
    else if (t.lane === 'review') line = `<span class="t-s">${icon('pr')}${esc(t.note)}</span>`;
    else if (t.lane === 'blocked') line = answered ? `<span class="t-s">${icon('check')}Вы ответили — команда продолжит</span>` : `<span class="t-s needs">${icon('flag')}${esc(t.note)}</span>`;
    const rows = [['Сложность', t.size], t.who && ['Кто', t.who], t.since && ['В работе', t.since], t.step && ['Шаг', t.step], t.pr && ['PR', `#${t.pr}${t.ci === 'ok' ? ', проверки прошли' : t.ci === 'fail' ? ', проверки не прошли' : ''}`]].filter(Boolean);
    return `<li class="tile-w"><button type="button" class="tile" data-act="task" data-arg="${t.id}" aria-expanded="${open}"><span class="t-n">#${t.id} · ${esc(t.size)}</span><span class="t-t">${esc(t.title)}</span>${line}</button>
      ${open ? `<div class="tile-d"><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><div class="acts">${t.lane === 'blocked' && !answered ? btn('q-open', 'Ответить', { arg: t.id, cls: 'main sm' }) : ''}${btn('ask', 'Спросить PM', { arg: `Что с задачей #${t.id} «${cut(t.title, 40)}»?`, ic: 'talk', cls: 'quiet sm' })}</div></div>` : ''}</li>`;
  }
  function boardStage() {
    if (cur.scene === 'empty') return `<div class="pad">${head('Доска', 'Задачи спринта и то, чем команда занята прямо сейчас')}${hollow('board', 'Спринт ещё не начат', 'Попросите PM спланировать первый спринт: задачи появятся здесь, а вопросы к вам — в «Ждут вас».', btn('ask', 'Попросить PM спланировать спринт', { arg: chatPrompts[1], cls: 'line', ic: 'talk' }))}</div>`;
    const stateWord = { done: 'готово', live: 'идёт', fail: 'ошибка' }; const stateIcon = { done: 'okc', live: 'live', fail: 'fail' };
    const side = `<button type="button" class="btn quiet" data-act="pause" aria-pressed="${ui.paused}">${icon(ui.paused ? 'play' : 'pause')}<span>${ui.paused ? 'Возобновить работу' : 'Поставить на паузу'}</span></button>`;
    return `<div class="pad bd">${head(esc(project.sprint), `${project.done} из ${project.total} задач к цели · демо ${esc(project.demo)}, ${esc(project.demoIn)}`, side)}
      <section class="now" aria-label="Кто что делает сейчас">${teamNow()}</section>
      <div class="work"><div class="lanes">${LANES.map(([id, label, ic]) => {
        const list = tasks.filter((t) => t.lane === id); const folded = id === 'done' && !ui.doneOpen;
        return `<section class="lane ${id}"><h2 class="lane-h">${icon(ic)}<span>${label}</span><b>${list.length}</b></h2>
          ${id === 'done' ? `<div class="lane-b"><button type="button" class="btn quiet sm" data-act="done-toggle" aria-expanded="${!folded}">${icon('down')}<span>${folded ? `Показать ${list.length} ${plural(list.length, ['задачу', 'задачи', 'задач'])}` : 'Свернуть'}</span></button>${folded ? '' : `<ul class="tiles settle">${list.map(taskTile).join('')}</ul>`}</div>`
            : `<ul class="tiles lane-b settle">${list.map(taskTile).join('')}</ul>`}</section>`;
      }).join('')}</div>
      <section class="runs"><h2 class="h">Прогоны сегодня</h2><ul>${runs.map((r, i) => {
        const open = ui.runOpen === i;
        return `<li><button type="button" class="run ${r.state}" data-act="run" data-arg="${i}" aria-expanded="${open}"><span class="r-s">${r.state === 'live' && !ui.paused ? '<span class="dot on beat" aria-hidden="true"></span>' : icon(stateIcon[r.state])}</span><span class="r-w">${esc(r.what)}</span><span class="r-st">${stateWord[r.state]}</span>
          <span class="r-n">${esc(r.at)}</span><span class="r-n">${esc(r.took)}</span><span class="r-n">${esc(r.cost)}</span>${icon('down', 'r-c')}</button>
          ${open ? `<p class="run-d">${esc(r.error ?? (r.state === 'live' ? `Идёт ${r.took}. Потрачено ${r.cost}.` : `Завершён без замечаний за ${r.took}. Стоил ${r.cost}.`))}</p>` : ''}</li>`;
      }).join('')}</ul><p class="sub">${esc(project.cost)} · лимит ${esc(project.limit)}</p></section></div></div>`;
  }

  // ---------- stage: what the talk is about (chat screen) ----------
  function focusStage() {
    const f = ui.focus;
    const glance = () => { const list = waiting().slice(0, 3);
      return `<div class="pad glance">${head('Коротко о проекте', `${esc(project.name)} · ${esc(NOW)}`)}
        <section><h2 class="h">Ждут вашего решения</h2>${list.length ? `<ul class="rows settle">${list.map((q, i) => qRow(q, i, 'obj-q')).join('')}</ul>${btn('nav', `Все вопросы: ${waiting().length}`, { arg: 'questions', ic: 'right' })}` : '<p class="sub">Ничего не ждёт вашего решения.</p>'}</section>
        <section><h2 class="h">В работе</h2>${cur.scene === 'empty' ? '<p class="sub">Сейчас ничего не в работе.</p>' : `${teamNow()}${btn('nav', 'Открыть доску', { arg: 'board', ic: 'board' })}`}</section></div>`; };
    if (!f || cur.scene === 'empty') return glance();
    const bar = (where, label) => `<p class="about"><span>${icon('talk')}Об этом сейчас разговор</span>${btn('nav', label, { arg: where, ic: 'right' })}<button type="button" class="btn quiet icon" data-act="focus-close" aria-label="Убрать со сцены">${icon('x')}</button></p>`;
    if (f.type === 'question') return `<div class="pad fq">${bar('questions', 'Все вопросы')}${questionDetail(qById(f.id))}</div>`;
    return `<div class="pad ds">${bar('designs', 'Все дизайны')}${designView(dByKey(f.id))}</div>`;
  }

  // ---------- stage: render ----------
  function renderStage(enter = '') {
    const fid = root.activeElement?.closest?.('.stage') ? fidOf(root.activeElement) : null;
    const keep = stage.querySelector('.stage-in')?.scrollTop ?? 0;
    const { screen, scene } = cur;
    const what = { home: 'сводку', questions: 'вопросы', board: 'доску', designs: 'дизайны', chat: 'сводку' }[screen];
    const html = scene === 'loading' || ui.retrying ? skeleton(screen)
      : scene === 'error' && screen !== 'chat' ? `<div class="pad">${head({ home: 'Сегодня', questions: 'Ждут вас', board: 'Доска', designs: 'Дизайны' }[screen])}${failed(what)}</div>`
      : screen === 'home' ? homeStage() : screen === 'questions' ? questionsStage() : screen === 'designs' ? designsStage() : screen === 'board' ? boardStage() : focusStage();
    stage.innerHTML = `<div class="stage-in${enter ? ` enter-${enter}` : ''}">${html}</div>`;
    const inner = stage.firstElementChild;
    if (!enter) inner.scrollTop = keep;
    if (fid) (stage.querySelector(`[data-act="${fid[0]}"][data-arg="${CSS.escape(fid[1])}"]`) ?? stage.querySelector(`input[data-arg="${CSS.escape(fid[1])}"][value="${fid[2]}"]`) ?? stage.querySelector('h2[tabindex],h1[tabindex]'))?.focus({ preventScroll: true });
  }
  const fidOf = (el) => { const b = el.closest('[data-act],[data-chg]'); return b ? [b.dataset.act ?? '', b.dataset.arg ?? '', b.value ?? ''] : ['', '', '']; };
  function renderToast() {
    const p = ui.pending;
    toastSlot.innerHTML = p ? `<div class="toast"><p><b>Ответ на #${p.qid}:</b> ${esc(cut(ui.answers[p.qid].label, 34))} <span aria-hidden="true">· отправим через <span data-left>${p.left}</span> с</span></p>${btn('undo', 'Отменить', { ic: 'undo', cls: 'inv' })}<i class="toast-bar" aria-hidden="true"></i></div>` : '';
  }
  function renderAll(enter = '') { app.dataset.screen = cur.screen; app.dataset.theme = cur.theme; app.dataset.motion = cur.motion; app.dataset.big = String(ui.big && cur.screen === 'designs'); renderRail(); renderTalk(); renderStage(enter); renderToast(); }

  // ---------- answers with an undo window ----------
  let pendingTick = null;
  function answer(qid, label) {
    commit(true);
    ui.answers[qid] = { label, sent: false }; ui.pending = { qid, left: 5 }; ui.own = null; ui.dChanges = false;
    const next = waiting()[0]; if (cur.screen === 'questions' && next) ui.qSel = next.id;
    const dNext = dWaiting()[0]; if (cur.screen === 'designs' && dNext) ui.dSel = dNext.key;
    renderRail(); renderStage('detail'); renderThread(); renderToast();
    pendingTick = setInterval(() => { if (!ui.pending) return; ui.pending.left--; if (ui.pending.left <= 0) return commit(); app.querySelectorAll('[data-left]').forEach((e) => { e.textContent = ui.pending.left; }); }, 1000);
    timers.add(pendingTick);
  }
  function commit(quick = false) {
    const p = ui.pending; if (!p) return;
    clearInterval(pendingTick); ui.pending = null; const a = ui.answers[p.qid]; a.sent = true;
    ui.thread.push({ from: 'note', text: `Вы ответили на #${p.qid}: ${a.label}`, key: ui.seq++, fresh: true });
    renderToast(); renderThread();
    const row = stage.querySelector(`[data-row="${p.qid}"]`);
    if (row && moving() && !quick) { row.classList.add('gone'); later(() => renderStage(), 300); } else if (!quick) renderStage();
  }
  function undo() {
    const p = ui.pending; if (!p) return;
    clearInterval(pendingTick); ui.pending = null; delete ui.answers[p.qid];
    const d = designs.find((x) => x.issue === p.qid);
    if (cur.screen === 'designs' && d) ui.dSel = d.key; else ui.qSel = p.qid;
    renderRail(); renderStage('detail'); renderThread(); renderToast();
    stage.querySelector('h2[tabindex]')?.focus({ preventScroll: true });
  }

  // ---------- motion ----------
  /** The object leaves the talk and lands on the stage: a ghost of the card flies between the two places. */
  function fly(from) {
    if (!moving() || !from || narrow()) return;
    const land = stage.querySelector('[data-land]'); if (!land) return;
    const base = app.getBoundingClientRect(); const to = land.getBoundingClientRect();
    const ghost = document.createElement('div'); ghost.className = 'ghost'; ghost.innerHTML = from.html;
    ghost.style.cssText = `left:${from.left - base.left}px;top:${from.top - base.top}px;width:${from.width}px;height:${from.height}px`;
    app.append(ghost);
    const k = Math.min(1.6, to.width / from.width);
    const done = () => ghost.remove();
    ghost.animate([{ transform: 'none', opacity: 1 }, { opacity: 0.85, offset: 0.5 }, { transform: `translate(${to.left - from.left}px,${to.top - from.top}px) scale(${k})`, opacity: 0 }], { duration: 400, easing: 'cubic-bezier(.3,.7,.2,1)' }).finished.then(done, done);
  }
  /** The shutter slides to the middle once, to show that the picture can be wiped. */
  function introWipe() {
    const all = [...stage.querySelectorAll('.cmp')]; if (!all.length || !moving()) return;
    const t0 = performance.now();
    const step = (t) => { const k = Math.min(1, (t - t0) / 400); const p = 86 - 36 * (1 - (1 - k) ** 3); all.forEach((c) => c.style.setProperty('--p', `${p}%`)); if (k < 1 && all[0].isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  // ---------- actions ----------
  function go(screen) { if (cur.screen === screen) { renderStage('stage'); return; } if (state.onNavigate) state.onNavigate(screen); else api.set({ screen }); }
  let flyFrom = null;
  const actions = {
    nav: (arg) => go(arg),
    obj: (arg, el) => {
      const [type, id] = arg.split(':'); flyFrom = el.closest('.talk') ? Object.assign(el.getBoundingClientRect().toJSON(), { html: el.innerHTML }) : null;
      if (type === 'question') { ui.qSel = Number(id); ui.qOpen = true; } else ui.dSel = id;
      if (cur.screen === 'chat' && !narrow()) { ui.focus = { type, id }; renderStage('stage'); renderThread(); fly(flyFrom); flyFrom = null; introWipe(); } else go(type === 'question' ? 'questions' : 'designs');
    },
    'obj-q': (arg) => { ui.focus = { type: 'question', id: arg }; renderStage('stage'); renderThread(); },
    'focus-close': () => { ui.focus = null; renderStage('stage'); renderThread(); },
    'q-open': (arg) => { ui.qSel = Number(arg); ui.qOpen = true; go('questions'); },
    'q-sel': (arg) => { ui.qSel = Number(arg); ui.qOpen = true; ui.own = null; renderStage('detail'); if (narrow()) stage.querySelector('.qd-t,.receipt h2')?.focus(); },
    'q-back': () => { ui.qOpen = false; renderStage('detail'); },
    'q-answer': (arg) => { const q = cur.screen === 'chat' ? qById(ui.focus.id) : qById(ui.qSel); answer(q.id, arg); },
    'q-own': (arg) => { ui.own = ui.own === Number(arg) ? null : Number(arg); renderStage(); stage.querySelector('#a-own')?.focus(); },
    scope: (arg) => { ui.scope = arg; renderStage(); },
    'd-sel': (arg) => { ui.dSel = arg; ui.dChanges = false; if (cur.screen === 'chat') ui.focus = { type: 'design', id: arg }; renderStage('detail'); introWipe(); },
    'd-mode': (arg) => { ui.dMode = arg; renderStage(); },
    'd-dev': (arg) => { ui.dDev = arg; renderStage(); },
    'd-more': () => { ui.dMore = !ui.dMore; renderStage(); },
    'd-big': () => { ui.big = !ui.big; app.dataset.big = String(ui.big); later(() => renderStage(), moving() ? 340 : 0); },
    'd-approve': () => { const d = cur.screen === 'chat' ? dByKey(ui.focus.id) : dByKey(ui.dSel) ?? dWaiting()[0]; answer(d.issue, 'Дизайн утверждён'); },
    'd-changes': () => { ui.dChanges = !ui.dChanges; renderStage(); stage.querySelector('#a-chg')?.focus(); },
    task: (arg) => { ui.taskOpen = ui.taskOpen === Number(arg) ? null : Number(arg); renderStage(); },
    run: (arg) => { ui.runOpen = ui.runOpen === Number(arg) ? null : Number(arg); renderStage(); },
    'done-toggle': () => { ui.doneOpen = !ui.doneOpen; renderStage(); },
    pause: () => { ui.paused = !ui.paused; renderStage(); },
    prompt: (arg) => send(chatPrompts[Number(arg)]),
    retry: () => { const m = ui.thread.find((x) => x.status === 'failed') ?? [...ui.thread].reverse().find((x) => x.from === 'you'); if (m) { m.status = 'failed'; ui.wait = { state: 'failed' }; send(m.text, true); } talk.querySelector('textarea')?.focus(); },
    ask: (arg) => ask(arg),
    undo: () => undo(),
    reload: () => { ui.retrying = true; renderStage(); later(() => { ui.retrying = false; renderStage('stage'); stage.querySelector('.hollow .btn')?.focus(); }, 900); },
  };
  const forms = {
    send: () => send(ui.draft),
    'q-own': (f) => { const text = f.querySelector('textarea').value.trim(); if (!text) return f.querySelector('textarea').focus(); const q = cur.screen === 'chat' ? qById(ui.focus.id) : qById(ui.qSel); answer(q.id, q.kind === 'design' ? `Нужны правки: ${text}` : text); },
    'd-changes': (f) => { const text = f.querySelector('textarea').value.trim(); if (!text) return f.querySelector('textarea').focus(); const d = cur.screen === 'chat' ? dByKey(ui.focus.id) : dByKey(ui.dSel); (ui.dNotes[d.key] ??= []).push({ who: 'Вы', text }); answer(d.issue, `Нужны правки: ${text}`); },
    'd-note': (f) => { const text = f.querySelector('input').value.trim(); if (!text) return; const d = cur.screen === 'chat' ? dByKey(ui.focus.id) : dByKey(ui.dSel); (ui.dNotes[d.key] ??= []).push({ who: 'Вы', text }); renderStage(); stage.querySelector('#a-note')?.focus(); },
  };
  const onClick = (e) => { const el = e.target.closest('[data-act]'); if (!el || el.disabled || !el.dataset.act) return; actions[el.dataset.act]?.(el.dataset.arg ?? '', el); };
  const onSubmit = (e) => { e.preventDefault(); forms[e.target.dataset.form]?.(e.target); };
  const onInput = (e) => {
    const t = e.target;
    if (t.dataset.in === 'draft') { ui.draft = t.value; grow(t); talk.querySelector('.send').disabled = !t.value.trim(); renderChips(); }
    else if (t.dataset.in === 'wipe') stage.querySelectorAll('.cmp').forEach((c) => { c.style.setProperty('--p', `${t.value}%`); const r = c.querySelector('input'); if (r !== t) r.value = t.value; });
  };
  const onChange = (e) => { const t = e.target; if (t.dataset.chg === 'q-opt') { ui.opt[t.dataset.arg] = t.value; renderStage(); } };
  const onKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && e.target.matches?.('textarea')) { e.preventDefault(); e.target.form?.requestSubmit(); }
    if (e.key === 'Escape' && ui.big) actions['d-big']();
  };
  app.addEventListener('click', onClick); app.addEventListener('submit', onSubmit); app.addEventListener('input', onInput); app.addEventListener('change', onChange); app.addEventListener('keydown', onKey);
  // The viewer picks Mac, iPhone or both from the stage width, so it follows a resize.
  let band = null;
  const watch = new ResizeObserver(() => { const b = narrow() ? 0 : stage.clientWidth < 1100 ? 1 : 2; if (band !== null && b !== band && (cur.screen === 'designs' || cur.screen === 'chat')) renderStage(); band = b; });
  watch.observe(stage);
  // A short thread sits on the composer; keep it there when the pane changes size.
  const pin = new ResizeObserver(() => { const sc = talk.querySelector('.scroll'); if (sc) sc.scrollTop = sc.scrollHeight; });
  pin.observe(talk);

  const api = {
    set(patch) {
      const prev = cur; cur = { ...cur, ...patch };
      if (cur.scene !== prev.scene) { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); timers.clear(); reset(); renderAll('stage'); return; }
      app.dataset.theme = cur.theme; app.dataset.motion = cur.motion;
      if (cur.screen !== prev.screen) {
        app.dataset.screen = cur.screen; app.dataset.big = String(ui.big && cur.screen === 'designs');
        renderRail(); renderStage('stage'); renderThread();
        if (flyFrom) { fly(flyFrom); flyFrom = null; }
        if (cur.screen === 'designs') introWipe();
        if (narrow() && root.activeElement?.closest?.('.rail')) return;
        if (narrow()) (cur.screen === 'chat' ? talk.querySelector('.scroll') : stage.querySelector('h1[tabindex]'))?.focus({ preventScroll: true });
      }
    },
    destroy() { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); watch.disconnect(); pin.disconnect(); app.remove(); },
  };
  reset(); renderAll();
  return api;
}
