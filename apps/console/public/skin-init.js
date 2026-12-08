/* Settles data-skin on <html> before the first paint (#1179, ADR 0012). A classic blocking script: the CSP allows
 * script-src 'self' only, and a module or deferred bundle would paint the wrong skin first. index.html ships
 * data-skin="pult", the default since #1253, so this only takes it off for a device that chose Paper Desk. Keep the key
 * and the values in step with `libs/console/shared/persisted-state` (skin-init.spec.ts runs this file against the model). */
(function () {
  try {
    const state = JSON.parse(window.localStorage.getItem('tc.state.v1') || 'null');
    if (state && state.version === 1 && state.skin === 'classic') {
      document.documentElement.removeAttribute('data-skin');
    }
  } catch {
    /* Storage off or garbled: the default look, same as a first launch. */
  }
})();
