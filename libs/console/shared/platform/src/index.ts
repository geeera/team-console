// Whole files only (`export *`), never `export { … } from` (#123, #1213): `main.ts` imports the install capture
// eagerly, and a named re-export would pull the platform reading and the install prompt into the initial bundle.
export * from './lib/app-badge';
export * from './lib/device-reader';
export * from './lib/device-storage';
export * from './lib/install-path';
export * from './lib/install-prompt';
export * from './lib/install-prompt-capture';
export * from './lib/lazy-initializer';
export * from './lib/platform';
export * from './lib/route-chunk-recovery';
export * from './lib/unsaved-input';
