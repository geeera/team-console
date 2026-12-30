/* Settles data-skin on <html> before the first paint (#1179, ADR 0012). A classic blocking script: the CSP allows
 * script-src 'self' only, and a module or deferred bundle would paint the wrong skin first. index.html ships
 * data-skin="pult", the default since #1253, so this only takes it off for a device that chose Paper Desk. Keep the
 * keys and the values in step with `SkinStore` in `libs/console/shared/persisted-state` (skin-init.spec.ts runs this
 * file against it). */
(function () {
  try {
    const stored = window.localStorage.getItem('tc.skin.v1');
    // Before the look had its own key it was part of the old state, which the app moves on its first start.
    const old = stored === null ? JSON.parse(window.localStorage.getItem('tc.state.v1') || 'null') : null;
    if (stored === 'classic' || (old && old.version === 1 && old.skin === 'classic')) {
      document.documentElement.removeAttribute('data-skin');
    }
  } catch {
    /* Storage off or garbled: the default look, same as a first launch. */
  }
})();
