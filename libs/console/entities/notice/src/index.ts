// Whole files only (`export *`), never `export { … } from` (#123): the shell reaches this barrel eagerly for the bell.
export * from './lib/notice.model';
export * from './lib/notices.api';
export * from './lib/notices.store';
export * from './lib/notice-card';
