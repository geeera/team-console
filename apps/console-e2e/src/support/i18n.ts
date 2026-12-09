import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Language } from '@shared/contracts';
import { WORKSPACE_ROOT } from '../stack/local-stack';

type Copy = (key: string, params?: Readonly<Record<string, string | number>>) => string;

function catalogueRootOf(lang: Language): unknown {
  const main: unknown = JSON.parse(
    readFileSync(join(WORKSPACE_ROOT, `libs/console/shared/i18n/src/lib/locales/${lang}.json`), 'utf8'),
  );
  // Environment setup's copy (#104) ships in its own lazy chunk and is merged under `env` at run time.
  const env: unknown = JSON.parse(
    readFileSync(join(WORKSPACE_ROOT, `libs/console/entities/environment/src/lib/copy/${lang}.json`), 'utf8'),
  );
  return { ...(main as Record<string, unknown>), env };
}

/** Every key path of `lang`'s catalogue, a plural's parent included: what the UI shows when a lookup misses. */
export function catalogueKeysOf(lang: Language): ReadonlySet<string> {
  const keys = new Set<string>();
  const walk = (node: unknown, path: string): void => {
    if (path !== '') {
      keys.add(path);
    }
    if (typeof node === 'object' && node !== null) {
      for (const [name, child] of Object.entries(node)) {
        walk(child, path === '' ? name : `${path}.${name}`);
      }
    }
  };
  walk(catalogueRootOf(lang), '');
  return keys;
}

function catalogue(lang: Language): Copy {
  const root = catalogueRootOf(lang);
  return (key, params = {}) => {
    let node: unknown = root;
    for (const part of key.split('.')) {
      node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[part] : undefined;
    }
    if (typeof node !== 'string') {
      throw new Error(`no ${lang} copy for ${key}`);
    }
    return node.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => {
      const value = params[name];
      if (value === undefined) {
        throw new Error(`${lang} copy ${key} needs {{${name}}}`);
      }
      return String(value);
    });
  };
}

/**
 * The Russian copy for `key`, with Transloco's `{{param}}` placeholders filled. Throws on an unknown key. The suite
 * runs with a ru-RU browser locale, so a first launch starts in Russian (the reference copy, ADR 0002); specs find
 * controls by the same strings a user reads.
 */
export const ru: Copy = catalogue('ru');

/** The English copy for `key`: for the language specs (#4). */
export const en: Copy = catalogue('en');

const copies = new Map<Language, Copy>();

/** The copy of any product language (#782), read once; for specs that loop over every language. */
export function copyIn(lang: Language): Copy {
  let copy = copies.get(lang);
  if (copy === undefined) {
    copy = catalogue(lang);
    copies.set(lang, copy);
  }
  return copy;
}
