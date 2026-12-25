import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './support/fixtures';
import type { Language } from '@shared/contracts';
import { copyIn, en, ru } from './support/i18n';
import { languagePicker, switchLanguage } from './support/language';
import { optionLabelsOf } from './support/select';

/**
 * The interface language (#4, finding #125): the first launch follows the device language, Settings switches the
 * whole visible UI without a reload, and the choice survives a reload (the PWA restart on iOS is the same page load
 * over the same localStorage). Read-only: nothing here writes to the Worker, so it runs against any target.
 */

type Copy = typeof ru;

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

/** A piece of the shell outside the page: the sidebar's navigation on a wide screen, the top bar's switcher below. */
function shellControl(page: Page, copy: Copy): Locator {
  return isPhone(page)
    ? page.getByRole('button', { name: copy('shell.openSwitcher') })
    : page.getByRole('navigation', { name: copy('shell.nav') });
}

async function expectSettingsIn(page: Page, lang: Language): Promise<void> {
  const copy = copyIn(lang);
  await expect(page.getByRole('heading', { level: 1, name: copy('settings.title') })).toBeVisible();
  // Settings holds settings and the account's own project list (#194, #1547 P1-4): GitHub, notifications,
  // language, and a lean «Проекты» group whose entries open each project's own settings — the full browsing list
  // (add, archive, per-project cards) stays on All projects. #1531: two groups of rows, each row under a kicker
  // or its own field label.
  await expect(
    page.getByRole('heading', { level: 2, name: copy('settings.groups.connections') }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: copy('settings.groups.device') })).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 3, name: copy('settings.gh.title'), exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: copy('push.title'), exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: copy('settings.languageChoose') })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: copy('settings.projects.title') })).toBeVisible();
  await expect(shellControl(page, copy)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

test.describe('on a Russian device', () => {
  test('starts in Russian; Settings switches to English at once and the choice survives a reload', async ({
    page,
  }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'ru');
    // #1423 V8: seven languages are a kit Select, each named in its own tongue.
    const picker = languagePicker(page);
    await expect(picker).toHaveAccessibleName(ru('settings.languageChoose'));
    await expect(picker).toHaveAttribute('data-value', 'ru');
    await expect(picker).toHaveText('Русский');
    expect(await optionLabelsOf(picker)).toEqual([
      'Русский',
      'English',
      'Українська',
      'Deutsch',
      'Español',
      'Polski',
      'Português',
    ]);

    // No reload: the same document switches, the shell included.
    const before = await page.evaluate(() => performance.timeOrigin);
    await switchLanguage(page, 'en');
    await expectSettingsIn(page, 'en');
    expect(await page.evaluate(() => performance.timeOrigin), 'the switch must not reload the page').toBe(
      before,
    );
    await expect(picker).toHaveText('English');
    await expect(picker.locator('[lang="en"]')).toHaveCount(1);
    await expectAccessible(page, 'Settings in English');

    await page.reload();
    await expectSettingsIn(page, 'en');

    // Elsewhere in the app too, after the restart.
    await page.goto('/overview');
    await expect(page.getByRole('heading', { level: 1, name: en('overview.title') })).toBeVisible();

    // And back to Russian, remembered as well.
    await page.goto('/settings');
    await switchLanguage(page, 'ru');
    await expectSettingsIn(page, 'ru');
    await page.reload();
    await expectSettingsIn(page, 'ru');
  });
});

test.describe('on an English device', () => {
  test.use({ locale: 'en-US' });

  test('the first launch starts in English', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'en');
  });
});

test.describe('on a device in another language', () => {
  test.use({ locale: 'ja-JP' });

  test('the first launch falls back to English', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'en');
  });
});

test.describe('on a German device', () => {
  test.use({ locale: 'de-DE' });

  test('the first launch starts in German', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'de');
  });
});

test.describe('on a Spanish device', () => {
  test.use({ locale: 'es-ES' });

  test('the first launch starts in Spanish', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'es');
  });
});

test.describe('on a Polish device', () => {
  test.use({ locale: 'pl-PL' });

  test('the first launch starts in Polish', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'pl');
  });
});

test.describe('on a Brazilian Portuguese device', () => {
  test.use({ locale: 'pt-BR' });

  test('the first launch starts in Portuguese', async ({ page }) => {
    await page.goto('/settings');
    await expectSettingsIn(page, 'pt-BR');
  });
});

// #1219: the console ships Brazilian Portuguese only, so a Portuguese device in another variant (or with no
// region at all) starts in it rather than falling back to English.
for (const locale of ['pt-PT', 'pt']) {
  test.describe(`on a ${locale} device`, () => {
    test.use({ locale });

    test('the first launch starts in Brazilian Portuguese', async ({ page }) => {
      await page.goto('/settings');
      await expectSettingsIn(page, 'pt-BR');
    });
  });
}
