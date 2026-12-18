import { InjectionToken } from '@angular/core';

/**
 * Who takes a lazy chunk a kit control loads on a press when that load fails (#1519). Chromium keeps a failed
 * `import()` for the page's whole life, so pressing again can never succeed there: the app provides a recovery that
 * loads the page afresh. The kit only hands the error on; without a provider the control just stays pressable.
 */
export interface LazyChunkFailureHandler {
  lazyChunkFailed(error: unknown): void;
}

export const LAZY_CHUNK_FAILURE = new InjectionToken<LazyChunkFailureHandler>(
  typeof ngDevMode !== 'undefined' && ngDevMode ? 'LAZY_CHUNK_FAILURE' : '',
);
