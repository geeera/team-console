// Whole files only (`export *`), never `export { … } from` (#123). The shell imports this barrel lazily for the bell,
// so it rides in a chunk shared with `/notices`, never in the initial bundle.
export * from './lib/notice.model';
export * from './lib/notices.api';
export * from './lib/notices.store';
export * from './lib/notice-card';
