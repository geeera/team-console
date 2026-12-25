/** Minimal shell; the review page replaces it later. `window.demo.set({dir,screen,theme,motion,scene,width,height})`. */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const s = { dir: Object.keys(DIRS)[0], screen: 'chat', theme: 'dark', motion: 'on', scene: 'normal', width: 0, height: 0 };
let live, host;
const eff = () => ({ screen: s.screen, theme: s.theme, scene: s.scene, motion: reduced.matches ? 'off' : s.motion, onNavigate: (n) => set({ screen: n }) });
function mountDir() {
  live?.destroy?.(); document.getElementById('app').replaceChildren();
  host = document.createElement('div'); host.className = 'host'; document.getElementById('app').append(host);
  const root = host.attachShadow({ mode: 'open' }); const st = document.createElement('style'); st.textContent = CSS_OF[s.dir]; root.append(st);
  const box = document.createElement('div'); box.style.cssText = 'height:100%'; root.append(box);
  size(); live = DIRS[s.dir].mount(root, eff());
}
function size() { host.style.width = s.width ? s.width + 'px' : '100vw'; host.style.height = s.height ? s.height + 'px' : '100vh'; }
function set(p) { const d = s.dir; Object.assign(s, p); if (p.dir && p.dir !== d) mountDir(); else { size(); live.set(eff()); } }
window.demo = { set, get: () => ({ ...s }) };
mountDir();
