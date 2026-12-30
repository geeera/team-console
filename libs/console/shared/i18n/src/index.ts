// Whole files only (`export *`), never `export { … } from` (#123, #1524): the app shell imports this barrel eagerly,
// and a named re-export put the whole file it names (the date formatters) into the initial bundle.
// A file with parts that must stay inside the lib gets a `*.public.ts` sibling. `tools/workspace-checks` keeps this
// file that way.
export * from './lib/i18n.providers';
export * from './lib/renderer-i18n.providers';
export * from './lib/languages';
export * from './lib/language-preference';
export * from './lib/plural';
export * from './lib/local-number';
export * from './lib/local-time';
export * from './lib/local-when';
export * from './lib/local-size';
export * from './lib/transloco.public';
export * from './lib/catalogue-parity';
