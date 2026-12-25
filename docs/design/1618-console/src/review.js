/** Review page: the overview text, the directions side by side, and each one full size. */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ids = Object.keys(DIRS); const app = document.getElementById('app'); const small = matchMedia('(max-width: 899px)');
const SCREENS = [['home', 'Сегодня'], ['questions', 'Ждут вас'], ['chat', 'Чат'], ['board', 'Доска'], ['designs', 'Дизайн']];
// The chosen direction has more screens than the three it was picked from.
const MORE = [['team', 'Команда'], ['analytics', 'Аналитика'], ['settings', 'Настройки']];
const screens = () => (s.view === 'd' ? [...SCREENS, ...MORE] : SCREENS);
const SCENES = [['normal', 'Обычное'], ['empty', 'Пусто'], ['error', 'Ошибка'], ['loading', 'Загрузка']];
const s = { view: 'overview', screen: 'designs', theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', scene: 'normal', device: 'mac', motion: 'on' };
let live = [];
const h = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v); e.append(...kids); return e; };
const eff = () => ({ screen: s.screen, theme: s.theme, scene: s.scene, motion: reduced.matches ? 'off' : s.motion, onNavigate: (screen) => { if (screen !== s.screen) set({ screen }); }, onTheme: (theme) => { if (theme !== s.theme) set({ theme }); } });
function host(d) { const e = h('div', { class: 'host' }); const root = e.attachShadow({ mode: 'open' }); const st = document.createElement('style'); st.textContent = CSS_OF[d]; const box = document.createElement('div'); box.style.height = '100%'; root.append(st, box); live.push([d, root, null]); return e; }
const seg = (cls, label, list, key) => h('div', { class: 'seg ' + cls, role: 'group', 'aria-label': label }, ...list.map(([v, t]) => h('button', { type: 'button', 'aria-pressed': String(s[key] === v), 'data-key': key, 'data-v': v, onclick: () => set({ [key]: v }) }, t)));
const pick = (label, list, key) => { const el = h('select', { id: 'pick-' + key, onchange: (e) => set({ [key]: e.target.value }) }, ...list.map(([v, t]) => h('option', { value: v }, t))); el.value = s[key]; return h('label', { class: 'set' }, h('span', { class: 'wide' }, label), el); };
function bar() {
  const views = [['overview', 'Обзор'], ...(ids.length > 1 ? [['compare', 'Рядом']] : []), ...ids.map((d) => [d, DIRS[d].meta.name])];
  const el = h('nav', { class: 'bar', 'aria-label': 'Просмотр' }, seg('views', 'Вид', views, 'view'));
  if (s.view !== 'overview') el.append(seg('', 'Экран', screens(), 'screen'), h('div', { class: 'seg push' }), pick('Состояние', SCENES, 'scene'), small.matches ? '' : pick('Устройство', [['mac', 'Mac'], ['phone', 'iPhone']], 'device'));
  else el.append(h('div', { class: 'push' }));
  el.append(pick('Тема', [['light', 'Светлая'], ['dark', 'Тёмная']], 'theme')); return el;
}
function compare() {
  const phone = s.device === 'phone' || small.matches; const [w, ht] = phone ? [390, 844] : [1440, 900];
  const box = h('div', { class: 'trio' + (phone ? ' phones' : ' stack'), style: `--n:${ids.length}` }, ...ids.map((d) => { const m = DIRS[d].meta; const fit = h('div', { class: 'fit' }, host(d)); fit.dataset.w = w; fit.dataset.h = ht; return h('section', { class: 'cell' }, h('header', {}, h('div', {}, h('h2', {}, m.name), h('p', {}, m.line)), h('button', { type: 'button', onclick: () => set({ view: d }) }, 'На весь экран')), fit); }));
  return box;
}
function refit() { for (const f of document.querySelectorAll('.fit')) { const w = +f.dataset.w, ht = +f.dataset.h, k = Math.min(1, f.clientWidth / w), e = f.firstElementChild; e.style.cssText = `width:${w}px;height:${ht}px;transform:scale(${k})`; f.style.height = ht * k + 'px'; } }
function draw() {
  const focus = document.activeElement?.dataset?.v && [document.activeElement.dataset.key, document.activeElement.dataset.v];
  live.forEach((l) => l[2]?.destroy?.()); live = [];
  const main = h('main', { tabindex: '-1' });
  if (s.view === 'overview') { const doc = h('article', { class: 'doc' }); doc.innerHTML = OVERVIEW; doc.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => set({ view: b.dataset.go, ...(b.dataset.screen ? { screen: b.dataset.screen } : {}) }))); main.append(doc); }
  else if (s.view === 'compare') main.append(compare());
  else main.append(h('div', { class: 'solo' + (s.device === 'phone' && !small.matches ? ' phone' : '') }, host(s.view)));
  app.replaceChildren(bar(), main); refit(); live.forEach((l) => { l[2] = DIRS[l[0]].mount(l[1], eff()); });
  if (focus) app.querySelector(`[data-key="${focus[0]}"][data-v="${focus[1]}"]`)?.focus();
}
function set(p) { const redraw = 'view' in p || 'device' in p; Object.assign(s, p); if (!screens().some(([v]) => v === s.screen)) s.screen = 'home'; document.documentElement.dataset.theme = s.theme; if (redraw) draw(); else { app.querySelector('nav').replaceWith(bar()); live.forEach((l) => l[2].set(eff())); } }
document.documentElement.dataset.theme = s.theme; app.style.cssText = 'display:flex;flex-direction:column;height:100%';
new ResizeObserver(refit).observe(app); small.addEventListener('change', draw);
window.demo = { set, get: () => ({ ...s }) }; draw();
