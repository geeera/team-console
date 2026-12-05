/* Sets data-skin on <html> before the first paint (#1179, ADR 0012). A classic blocking script: the CSP allows
 * script-src 'self' only, and a module or deferred bundle would paint Paper Desk first. Keep the key and the value
 * in step with `libs/console/shared/persisted-state` (skin-init.spec.ts runs this file against the model). */
(function () {
  try {
    const state = JSON.parse(window.localStorage.getItem('tc.state.v1') || 'null');
    if (state && state.version === 1 && state.skin === 'pult') {
      document.documentElement.setAttribute('data-skin', 'pult');
    }
  } catch {
    /* Storage off or garbled: the default look, same as a first launch. */
  }
})();
