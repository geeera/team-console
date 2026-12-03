#!/usr/bin/env node
// Translation workflow helper (#782, docs/i18n/README.md).
//   node tools/i18n/chunks.mjs split <lang> <outDir>   reference copy -> chunk files <outDir>/NN-<namespaces>.ref.json
//   node tools/i18n/chunks.mjs merge <lang> <dir>      <dir>/*.<lang>.json -> locales/<lang>.json + environment copy
// Chunks hold whole top-level namespaces so a translator sees related keys together; the environment copy is chunk `env`.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const CATALOGUE = (lang) => join(ROOT, 'libs/console/shared/i18n/src/lib/locales', `${lang}.json`);
const ENV_COPY = (lang) => join(ROOT, 'libs/console/entities/environment/src/lib/copy', `${lang}.json`);
const REFERENCE = 'ru';
const CHUNK_BYTES = 22_000;

const [command, lang, dir] = process.argv.slice(2);
if (!['split', 'merge'].includes(command) || !lang || !dir) {
  console.error('usage: chunks.mjs split|merge <lang> <dir>');
  process.exit(2);
}

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

if (command === 'split') {
  mkdirSync(dir, { recursive: true });
  const reference = read(CATALOGUE(REFERENCE));
  const english = read(CATALOGUE('en'));
  let batch = {};
  let size = 0;
  let index = 0;
  const flush = () => {
    if (Object.keys(batch).length === 0) return;
    const name = String(index++).padStart(2, '0');
    const base = `${name}-${Object.keys(batch).join('+').slice(0, 60)}`;
    write(join(dir, `${base}.ref.json`), batch);
    // English beside the reference: a second witness of the meaning for the translator and the reviewer.
    write(
      join(dir, `${base}.en.json`),
      Object.fromEntries(Object.keys(batch).map((key) => [key, english[key]])),
    );
    batch = {};
    size = 0;
  };
  for (const [namespace, value] of Object.entries(reference)) {
    const bytes = JSON.stringify(value).length;
    if (size > 0 && size + bytes > CHUNK_BYTES) flush();
    batch[namespace] = value;
    size += bytes;
    if (size > CHUNK_BYTES) flush();
  }
  flush();
  write(join(dir, 'env.ref.json'), read(ENV_COPY(REFERENCE)));
  write(join(dir, 'env.en.json'), read(ENV_COPY('en')));
} else {
  const merged = {};
  let env = null;
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(`.${lang}.json`))
    .sort()) {
    const part = read(join(dir, file));
    if (file.startsWith('env.')) env = part;
    else Object.assign(merged, part);
  }
  const reference = read(CATALOGUE(REFERENCE));
  // Keep the reference's namespace order so diffs between languages line up.
  const ordered = Object.fromEntries(Object.keys(reference).map((key) => [key, merged[key]]));
  write(CATALOGUE(lang), ordered);
  if (env !== null) write(ENV_COPY(lang), env);
}
