import type { Page } from '@playwright/test';
import type { Language } from '@shared/contracts';
import { expect, test } from './support/fixtures';
import { catalogueKeysOf, copyIn } from './support/i18n';

/**
 * No flash of untranslated keys on the first load (#1213): every catalogue, the device's one included, is a lazy
 * chunk, and the start waits for it before the first render. A recorder installed before any script notes every text
 * and label the page ever shows, and the shell's skip link as it was first rendered: Transloco draws nothing (not the
 * key) for a catalogue still loading, so a render ahead of its catalogue shows as a blank first frame. Scripts are
 * held back a moment so such a render would be caught. Read-only: it runs against any target.
 */

declare global {
  interface Window {
    __shownCopy?: Set<string>;
    /** The shell's skip link text in the first frame it was in, before anything else could change it. */
    __firstSkipText?: string;
  }
}

/** Runs in the page before its own scripts; records text and labels as they are added or changed. */
function recordShownCopy(): void {
  const shown = new Set<string>();
  window.__shownCopy = shown;
  const labels = ['aria-label', 'title', 'placeholder'];
  const note = (value: string | null | undefined): void => {
    const text = value?.trim();
    if (text) {
      shown.add(text);
    }
  };
  const noteTree = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      note(node.nodeValue);
      return;
    }
    if (node instanceof Element) {
      labels.forEach((name) => note(node.getAttribute(name)));
      node.childNodes.forEach(noteTree);
    }
  };
  new MutationObserver((records) => {
    // Observer callbacks run after the render that caused them and before the paint: this is the first frame.
    if (window.__firstSkipText === undefined) {
      const skip = document.querySelector('.shell__skip');
      if (skip !== null) {
        window.__firstSkipText = skip.textContent?.trim() ?? '';
      }
    }
    for (const record of records) {
      if (record.type === 'childList') {
        record.addedNodes.forEach(noteTree);
      } else if (record.type === 'characterData') {
        note(record.target.nodeValue);
      } else if (record.target instanceof Element && record.attributeName !== null) {
        note(record.target.getAttribute(record.attributeName));
      }
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: labels,
  });
}

const DEVICE_LOCALES: Readonly<Record<'ru' | 'en' | 'uk', string>> = {
  ru: 'ru-RU',
  en: 'en-US',
  uk: 'uk-UA',
};

interface FirstLoad {
  readonly shown: string[];
  readonly firstSkipText: string | undefined;
}

async function firstLoad(page: Page, lang: Language): Promise<FirstLoad> {
  await page.addInitScript(recordShownCopy);
  await page.route('**/*.js', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.continue();
  });
  const copy = copyIn(lang);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 1, name: copy('settings.title') })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  // The shell's own lazy parts (the sidebar's switcher, the toast outlet) have landed too.
  await page.waitForLoadState('networkidle');
  return page.evaluate(() => ({
    shown: [...(window.__shownCopy ?? [])],
    firstSkipText: window.__firstSkipText,
  }));
}

for (const lang of ['ru', 'en', 'uk'] as const) {
  test.describe(`a first load on a ${lang} device`, () => {
    test.use({ locale: DEVICE_LOCALES[lang] });

    test(`shows no catalogue key, only ${lang} copy`, async ({ page }) => {
      const { shown, firstSkipText } = await firstLoad(page, lang);
      const keys = catalogueKeysOf('ru');

      expect(firstSkipText, 'the shell is in this language from its first frame').toBe(
        copyIn(lang)('shell.skip'),
      );
      expect(shown.length, 'the recorder saw the page render').toBeGreaterThan(5);
      expect(shown.filter((text) => keys.has(text))).toEqual([]);
    });
  });
}
