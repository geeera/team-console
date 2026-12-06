#!/usr/bin/env node
// The design renderer as one self-contained document (#780 S3). The renderer runs in a sandboxed frame at an opaque
// origin, so every request it made would leave without the console's cookies — and Cloudflare Access, in front of
// every deployed console, would refuse it. So the page makes none: the script (one ES module, re-bundled from the
// Angular output) and the stylesheet are inline, the fonts are data: URIs, and the api Worker serves the page with a
// CSP that allows exactly this script by its hash (apps/api/src/routes/design-renderer.ts).
//
//   node apps/design-renderer/scripts/inline-page.mjs <browser build dir> <fonts dir> <out dir>
//
// Writes <out dir>/page.json: { html, scriptHash }. Fails on anything that would make the page reach the network.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const STYLESHEET = /<link rel="stylesheet" href="([\w.-]+\.css)"[^>]*>/;
const MODULE_SCRIPT = /<script src="([\w.-]+\.js)" type="module"><\/script>/;
const MODULE_PRELOAD = /<link rel="modulepreload" href="[\w.-]+\.js">/g;
const FONT_URL = /url\((['"]?)\/fonts\/([\w.-]+\.woff2)\1\)/g;

/** The CSP source for an inline script: `'sha256-<base64>'` of its exact text. */
export function scriptHashOf(code) {
  return `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
}

/** Throws unless `text` cannot end its own element early and, for a stylesheet, loads nothing. */
export function assertSelfContained(kind, text) {
  const closer = kind === 'script' ? /<\/script/i : /<\/style/i;
  if (closer.test(text)) {
    throw new Error(`inline ${kind} contains its closing tag`);
  }
  if (kind === 'style') {
    const urls = [...text.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g)].map((match) => match[2]);
    const remote = urls.filter((url) => !url.startsWith('data:'));
    if (remote.length > 0 || /@import/i.test(text)) {
      throw new Error(`inline style still loads ${remote[0] ?? 'an @import'}`);
    }
  }
}

/** Replaces each `/fonts/<file>.woff2` with its bytes as a data: URI. */
export function inlineFonts(css, readFont) {
  return css.replace(FONT_URL, (_match, _quote, file) => {
    return `url(data:font/woff2;base64,${readFont(file).toString('base64')})`;
  });
}

/** Builds the page from the Angular build's index.html, its script bundled to one module and its stylesheet. */
export function pageOf({ indexHtml, script, css }) {
  assertSelfContained('script', script);
  assertSelfContained('style', css);
  const stylesheet = STYLESHEET.exec(indexHtml);
  const module = MODULE_SCRIPT.exec(indexHtml);
  if (stylesheet === null || module === null) {
    throw new Error('index.html has no stylesheet link or module script');
  }
  const html = indexHtml
    .replace(MODULE_PRELOAD, '')
    .replace(stylesheet[0], () => `<style>${css}</style>`)
    .replace(module[0], () => `<script type="module">${script}</script>`);
  if (/<(script|link)\b[^>]*\b(src|href)=/i.test(html)) {
    throw new Error('the page still references a file');
  }
  return { html, scriptHash: scriptHashOf(script) };
}

async function main([browserDir, fontsDir, outDir]) {
  if (browserDir === undefined || fontsDir === undefined || outDir === undefined) {
    throw new Error('usage: inline-page.mjs <browser build dir> <fonts dir> <out dir>');
  }
  const indexHtml = readFileSync(join(browserDir, 'index.html'), 'utf8');
  const entry = MODULE_SCRIPT.exec(indexHtml)?.[1];
  const stylesheet = STYLESHEET.exec(indexHtml)?.[1];
  if (entry === undefined || stylesheet === undefined) {
    throw new Error('index.html has no stylesheet link or module script');
  }
  const bundled = await build({
    entryPoints: [join(browserDir, entry)],
    bundle: true,
    format: 'esm',
    minify: true,
    platform: 'browser',
    write: false,
    legalComments: 'none',
    logLevel: 'error',
    metafile: true,
  });
  // The bundle must be one module: any import left, static or dynamic, would be a request from the frame.
  const imports = Object.values(bundled.metafile.outputs).flatMap((output) => output.imports);
  if (imports.length > 0) {
    throw new Error(`the renderer bundle still imports ${imports.map((i) => i.path).join(', ')}`);
  }
  const script = bundled.outputFiles[0].text.trimEnd();
  const css = inlineFonts(readFileSync(join(browserDir, stylesheet), 'utf8'), (file) =>
    readFileSync(join(fontsDir, basename(file))),
  );
  const page = pageOf({ indexHtml, script, css });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'page.json'), JSON.stringify(page));
  console.log(`design renderer page: ${Math.round(page.html.length / 1024)} kB, script ${page.scriptHash}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
