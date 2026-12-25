/** Builds a self-contained page: node build.mjs [out.html] (every direction, for checks), node build.mjs --review [out.html] (the owner's page, the chosen direction) or --review --all. Skips directions that are not written yet. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const flag = (name) => { const i = process.argv.indexOf(name); if (i < 0) return false; process.argv.splice(i, 1); return true; };
const review = flag('--review'); // the owner's page with an overview
const all = flag('--all'); // the review page with the three earlier directions too
const here = dirname(fileURLToPath(import.meta.url)); const repo = join(here, '../../..');
const src = (f) => readFileSync(join(here, 'src', f), 'utf8');
const RANGE = { latin: 'U+0000-02FF,U+2000-20CF,U+2100-218F,U+2190-22FF', cyrillic: 'U+0400-052F,U+2116,U+20B4' };
const fonts = JSON.parse(src('fonts.json')).map((f) => `@font-face{font-family:'${f.family}';font-weight:${f.weight};font-display:swap;unicode-range:${RANGE[f.range]};src:url(data:font/woff2;base64,${readFileSync(join(repo, f.file)).toString('base64')}) format('woff2')}`).join('\n');
// Each module becomes a function scope, so the page needs no bundler and no relative imports.
const strip = (code) => { const names = []; const body = code.replace(/^import\s+[^;]+;\s*$/gm, '').replace(/^export\s+(const|let|function|async function|class)\s+([\w$]+)/gm, (_, k, n) => { names.push(n); return `${k} ${n}`; }); return { body, names }; };
const mod = (id, file) => { const { body, names } = strip(src(file)); return `const ${id} = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();`; };
const dirs = (review && !all ? ['d'] : ['a', 'b', 'c', 'd']).filter((d) => existsSync(join(here, `src/dir-${d}.js`)));
const uses = (d) => src(`dir-${d}.js`).match(/^import\s+\{([^}]+)\}\s+from\s+'\.\/(content|shots)\.js';/gm) ?? [];
const dirCode = dirs.map((d) => { const heads = uses(d).map((l) => { const [, n, m] = l.match(/\{([^}]+)\}\s+from\s+'\.\/(content|shots)/); return `const {${n.replace(/\sas\s/g, ': ')}} = ${m === 'content' ? 'CONTENT' : 'SHOTS'};`; }).join('\n'); const { body, names } = strip(src(`dir-${d}.js`)); return `const DIR_${d} = (() => {\n${heads}\n${body}\nreturn { ${names.join(', ')} };\n})();`; }).join('\n');
const script = [mod('CONTENT', 'content.js'), mod('SHOTS', 'shots.js'), dirCode, `const DIRS = { ${dirs.map((d) => `${d}: DIR_${d}`).join(', ')} };`, `const CSS_OF = { ${dirs.map((d) => `${d}: ${JSON.stringify(src(`dir-${d}.css`))}`).join(', ')} };`, review ? `const OVERVIEW = ${JSON.stringify(src('overview.html'))};\n${src('review.js')}` : src('shell.js')].join('\n').replaceAll('</script', '<\\/script');
const out = process.argv[2] ?? join(here, 'index.html');
writeFileSync(out, src('shell.html').replace('/*FONTS*/', () => fonts).replace('/*SHELL_CSS*/', () => src(review ? 'review.css' : 'shell.css')).replace('/*SCRIPT*/', () => script));
console.log(out, 'directions:', dirs.join(',') || 'none');
