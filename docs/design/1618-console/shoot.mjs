/** node shoot.mjs <page.html> <outDir> <dir> [screens] [WxH,...] [themes] [scenes]: screenshots plus overflow and error checks. */
import { createRequire } from 'node:module'; import { mkdirSync } from 'node:fs'; import { resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const [page, out, dir, screens = 'home,questions,chat,board,designs', sizes = '1440x900,390x844', themes = 'dark,light', scenes = 'normal'] = process.argv.slice(2);
mkdirSync(out, { recursive: true }); const jobs = [];
for (const s of screens.split(',')) for (const z of sizes.split(',')) for (const t of themes.split(',')) for (const c of scenes.split(',')) jobs.push([s, z, t, c]);
const b = await chromium.launch(); let bad = 0;
await Promise.all([0, 1, 2, 3, 4, 5].map(async () => { for (let j = jobs.shift(); j; j = jobs.shift()) { const [s, z, t, c] = j; const [w, h] = z.split('x').map(Number);
  const p = await b.newPage({ viewport: { width: w, height: h } }); const name = `${dir}-${s}-${w}-${t}${c === 'normal' ? '' : '-' + c}`;
  p.on('pageerror', (e) => { bad++; console.log('ERROR', name, e.message); });
  await p.goto('file://' + resolve(page)); await p.evaluate((x) => window.demo.set(x), { dir, screen: s, theme: t, scene: c, motion: 'off', width: w, height: h }); await p.waitForTimeout(350);
  const over = await p.evaluate((w) => [...document.querySelector('.host').shadowRoot.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); if (!r.width || r.right <= w + 1 || e.closest('svg,[data-scroll-x]')) return false; return true; }).slice(0, 3).map((e) => e.className || e.tagName), w);
  if (over.length) { bad++; console.log('OVERFLOW', name, over.join(' | ')); }
  await p.screenshot({ path: `${out}/${name}.png` }); await p.close(); } }));
await b.close(); console.log(bad ? `${bad} problems` : 'ok');
