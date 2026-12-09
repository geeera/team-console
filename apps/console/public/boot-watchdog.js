/* Boot watchdog (#1316). Right after a PWA update, the main bundle has been seen to hang behind the service worker:
 * the app never starts and the screen stays blank, out of reach of RouteChunkRecovery, which runs inside the app.
 *
 * - Under a service worker every file the start needs comes from its cache and no app initializer waits on the
 *   network, so a healthy start takes well under 2 s even on an older phone. 10 s without Angular's `ng-version`
 *   on <tc-root> means it is stuck: the page reloads once.
 * - Without a controlling worker (a first visit, a slow network) it never reloads: that would only restart a download.
 * - The reload is spent through a `sessionStorage` mark (per tab, as RouteChunkRecovery's), so a start that is stuck
 *   again shows a static error with a manual reload instead of looping. A start that succeeds clears the mark.
 *
 * A classic deferred script, as the CSP allows script-src 'self' only (no inline script). It cannot read the i18n
 * catalogues, so COPY repeats three existing keys, and boot-watchdog.spec.ts keeps them, the language key and the
 * language list in step with the app. */
(function () {
  const MARK_KEY = 'tc.boot-reload.v1';
  const LANG_KEY = 'tc.lang.v1';
  const WAIT_MS = 10000;
  // shell.screenFailed, shell.screenFailedHint, ui.error.retry: the same words as the app's own screen error state.
  const COPY = {
    ru: ['Не удалось открыть экран', 'Проверьте связь и попробуйте ещё раз.', 'Повторить'],
    en: ["Couldn't open this screen", 'Check your connection and try again.', 'Try again'],
    uk: ['Не вдалося відкрити екран', 'Перевірте зв’язок і спробуйте ще раз.', 'Повторити'],
    de: [
      'Der Bildschirm konnte nicht geöffnet werden',
      'Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
      'Erneut versuchen',
    ],
    es: ['No se pudo abrir la pantalla', 'Compruebe la conexión e inténtelo de nuevo.', 'Reintentar'],
    pl: ['Nie udało się otworzyć ekranu', 'Należy sprawdzić połączenie i spróbować ponownie.', 'Ponów'],
    'pt-BR': ['Não foi possível abrir a tela', 'Verifique a conexão e tente novamente.', 'Tentar de novo'],
  };

  const app = document.querySelector('tc-root');
  if (app === null) {
    return;
  }
  const storage = (function () {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  })();
  let timer = null;
  let panel = null;

  const isStarted = function () {
    return app.hasAttribute('ng-version');
  };

  const removeMark = function () {
    try {
      storage?.removeItem(MARK_KEY);
    } catch (error) {
      console.warn('[boot] could not clear the reload mark', error);
    }
  };

  /** True when the one reload is still unspent and is now marked as spent. */
  const spendReload = function () {
    try {
      if (storage === null || storage.getItem(MARK_KEY) !== null) {
        return false;
      }
      storage.setItem(MARK_KEY, location.pathname);
      return true;
    } catch (error) {
      console.warn('[boot] could not store the reload mark', error);
      return false;
    }
  };

  /** The app's language as it would start: the stored choice, else the device's, else English. */
  const langOf = function () {
    try {
      const stored = window.localStorage.getItem(LANG_KEY);
      if (stored !== null && Object.hasOwn(COPY, stored)) {
        return stored;
      }
    } catch {
      /* Storage off: the device decides, as on a first launch. */
    }
    const tag = String(
      (navigator.languages && navigator.languages[0]) || navigator.language || '',
    ).toLowerCase();
    const langs = Object.keys(COPY);
    return (
      langs.find((lang) => lang.toLowerCase() === tag) ||
      langs.find((lang) => lang.toLowerCase().split('-')[0] === tag.split('-')[0]) ||
      'en'
    );
  };

  const showFailed = function () {
    const lang = langOf();
    const [title, hint, action] = COPY[lang];
    panel = document.createElement('div');
    panel.className = 'tc-boot-failed';
    panel.setAttribute('role', 'alert');
    panel.setAttribute('data-testid', 'boot-failed');
    panel.lang = lang;
    const heading = document.createElement('p');
    heading.className = 'tc-boot-failed__title';
    heading.textContent = title;
    const text = document.createElement('p');
    text.className = 'tc-boot-failed__hint';
    text.textContent = hint;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tc-boot-failed__reload';
    button.textContent = action;
    // Keeps the mark: a start that hangs again comes back here, not into a reload loop.
    button.addEventListener('click', function () {
      location.reload();
    });
    panel.append(heading, text, button);
    document.body.append(panel);
  };

  const onStarted = function () {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    panel?.remove();
    panel = null;
    removeMark();
  };

  const onStuck = function () {
    timer = null;
    if (isStarted()) {
      return;
    }
    if (spendReload()) {
      console.warn('[boot] the app did not start; loading it once more');
      location.reload();
      return;
    }
    console.error('[boot] the app did not start after a reload; showing the error state');
    showFailed();
  };

  if (isStarted()) {
    onStarted();
    return;
  }
  const watcher = new MutationObserver(function () {
    if (isStarted()) {
      watcher.disconnect();
      onStarted();
    }
  });
  watcher.observe(app, { attributes: true, attributeFilter: ['ng-version'] });
  if (navigator.serviceWorker?.controller) {
    timer = setTimeout(onStuck, WAIT_MS);
  }
})();
