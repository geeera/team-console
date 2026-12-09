import { LANG_STORAGE_KEY } from '@console/shared/i18n';
import { LANGUAGES, type Language } from '@shared/contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `public/boot-watchdog.js` runs before the app (#1316) and cannot import anything, so this runs the real file: its
 * copy against the catalogues, its language key against the app's, and its one-reload guard against a stuck start.
 */
const script = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'boot-watchdog.js'), 'utf8');
const MARK_KEY = 'tc.boot-reload.v1';
const WAIT_MS = 10_000;

function catalogueCopyOf(lang: Language): string[] {
  const path = join(
    import.meta.dirname,
    '../../../../libs/console/shared/i18n/src/lib/locales',
    `${lang}.json`,
  );
  const catalogue = JSON.parse(readFileSync(path, 'utf8')) as {
    shell: { screenFailed: string; screenFailedHint: string };
    ui: { error: { retry: string } };
  };
  return [catalogue.shell.screenFailed, catalogue.shell.screenFailedHint, catalogue.ui.error.retry];
}

describe('boot-watchdog.js', () => {
  const reload = vi.fn();
  let app: HTMLElement;

  function run(options: { underWorker?: boolean; languages?: readonly string[] } = {}): void {
    const { underWorker = true, languages = ['ru-RU'] } = options;
    const navigator = {
      languages,
      language: languages[0],
      serviceWorker: { controller: underWorker ? {} : null },
    };
    // A classic script's scope, as the browser runs it, with the two globals jsdom will not let a spec replace.
    new Function('location', 'navigator', script)({ pathname: '/overview', reload }, navigator);
  }

  async function start(): Promise<void> {
    app.setAttribute('ng-version', '22.0.0');
    // MutationObserver records are delivered in a microtask.
    await Promise.resolve();
  }

  const failed = (): HTMLElement | null => document.querySelector('[data-testid="boot-failed"]');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    app = document.createElement('tc-root');
    document.body.append(app);
  });

  afterEach(() => {
    document.body.replaceChildren();
    sessionStorage.clear();
    localStorage.clear();
    reload.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reloads once when the app has not started 10 s after a load under the worker', () => {
    run();
    vi.advanceTimersByTime(WAIT_MS - 1);
    expect(reload).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(MARK_KEY)).toBe('/overview');
    expect(failed()).toBeNull();
  });

  it('leaves a start in time alone and clears the mark of an earlier reload', async () => {
    sessionStorage.setItem(MARK_KEY, '/overview');
    run();
    await start();
    vi.advanceTimersByTime(WAIT_MS * 2);

    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(MARK_KEY)).toBeNull();
  });

  it('shows the error state instead of a second reload, and its button reloads keeping the mark', () => {
    sessionStorage.setItem(MARK_KEY, '/overview');
    run();
    vi.advanceTimersByTime(WAIT_MS);

    expect(reload).not.toHaveBeenCalled();
    const panel = failed();
    expect(panel?.getAttribute('role')).toBe('alert');
    expect(panel?.lang).toBe('ru');
    expect(panel?.textContent).toContain(catalogueCopyOf('ru')[0]);

    panel?.querySelector('button')?.click();
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(MARK_KEY)).toBe('/overview');
  });

  it('takes the error state away when the app starts late after all', async () => {
    sessionStorage.setItem(MARK_KEY, '/overview');
    run();
    vi.advanceTimersByTime(WAIT_MS);
    expect(failed()).not.toBeNull();

    await start();
    expect(failed()).toBeNull();
    expect(sessionStorage.getItem(MARK_KEY)).toBeNull();
  });

  it('never reloads a load the worker does not control, but still clears the mark on start', async () => {
    sessionStorage.setItem(MARK_KEY, '/overview');
    run({ underWorker: false });
    vi.advanceTimersByTime(WAIT_MS * 3);
    expect(reload).not.toHaveBeenCalled();
    expect(failed()).toBeNull();

    await start();
    expect(sessionStorage.getItem(MARK_KEY)).toBeNull();
  });

  it('shows the error state at once without session storage, since nothing could stop a loop', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    run();
    vi.advanceTimersByTime(WAIT_MS);

    expect(reload).not.toHaveBeenCalled();
    expect(failed()).not.toBeNull();
  });

  it.each(LANGUAGES.map((lang) => [lang]))(
    'words the error state in the chosen %s as the app does',
    (lang) => {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
      sessionStorage.setItem(MARK_KEY, '/overview');
      run({ languages: ['ja-JP'] });
      vi.advanceTimersByTime(WAIT_MS);

      const panel = failed();
      expect(panel?.lang).toBe(lang);
      const [title, hint, action] = catalogueCopyOf(lang);
      expect([...(panel?.children ?? [])].map((child) => child.textContent)).toEqual([title, hint, action]);
    },
  );

  it.each([
    ['pt-PT', 'pt-BR'],
    ['uk-UA', 'uk'],
    ['ja-JP', 'en'],
  ])('without a stored choice, a device in %s gets %s', (device, lang) => {
    localStorage.setItem(LANG_STORAGE_KEY, 'tlh');
    sessionStorage.setItem(MARK_KEY, '/overview');
    run({ languages: [device] });
    vi.advanceTimersByTime(WAIT_MS);

    expect(failed()?.lang).toBe(lang);
  });
});
