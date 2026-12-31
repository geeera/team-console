import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { settled } from './support/motion';
import { seed } from './support/stack';

/**
 * Questions with enough context to decide in the console (#276): the team's sections of the issue body as plain text
 * in a fixed order, a fallback for older questions, and never the raw answer line. Fixture #90004 has every section
 * (and a hostile tag in one), #90007 none, #90001 is from outside the team.
 */

const card = (page: Page, issue: number): Locator => page.locator(`li[data-number="${issue}"]`);
const ANSWER_LINE = /Your answer|Ваш ответ|Твой ответ/u;
const STORYBOOK = 'https://team-console-storybook.pages.dev';

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

test('a team question shows each section in its slot, in order, as text', async ({ page }) => {
  await page.goto('/needs-you');
  const design = card(page, 90004);

  await expect(design.getByRole('heading', { name: 'Экран дизайна и демо' })).toBeVisible();
  await expect(design.getByRole('article', { name: 'Экран дизайна и демо' })).toBeVisible();
  await expect(design.getByTestId('github-title')).toHaveText(
    `${ru('questions.onGitHub')} Дизайн #20: экран дизайна и демо`,
  );
  await expect(design.getByTestId('question-text')).toHaveText(
    'Утвердить дизайн экрана «Дизайн и демо»: дизайны, которые ждут вашего согласования, и открытое демо спринта на одном экране.',
  );
  const recommendation = design.getByTestId('recommendation');
  await expect(recommendation).toContainText(ru('questions.recommends'));
  await expect(recommendation).toContainText(
    `${ru('questions.recommend.approveDesign')} Повторяет уже утверждённые карточки «Ждут вас». Новых паттернов нет.`,
  );
  const outcomes = design.getByTestId('outcomes');
  await expect(outcomes.locator('dt')).toHaveText([
    ru('questions.outcome.ifApproveDesign'),
    ru('questions.outcome.ifReject'),
  ]);
  await expect(outcomes.locator('dd')).toHaveText([
    'Разработчик начнёт #20 по этому дизайну, к демо 16 октября.',
    'Дизайнер переделает экран по вашему комментарию. #20 подождёт.',
  ]);
  await expect(design.getByTestId('cost')).toHaveText(
    `${ru('questions.cost')} Бесплатно. Риск низкий: новых зависимостей нет.`,
  );

  // Top to bottom: question, recommendation, outcomes, cost, then the answer buttons.
  const tops = await Promise.all(
    [
      design.getByTestId('question-text'),
      recommendation,
      outcomes,
      design.getByTestId('cost'),
      design.locator('[data-command="approve"]'),
    ].map(async (locator) => (await locator.boundingBox())?.y ?? Number.NaN),
  );
  expect(tops).toEqual([...tops].sort((a, b) => a - b));

  // The hostile tag in a section never became an element, nor visible markup; the only images are the design's
  // previews from the file route (#290).
  await expect(design.locator('img:not([data-testid="design-thumb"])')).toHaveCount(0);
  await expect(design.locator('[onerror]')).toHaveCount(0);
  await expect(design).not.toContainText('onerror');
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  await expectAccessible(page, 'Needs you, question with context');
});

test('an older question without the sections falls back to its first paragraph and the answer options', async ({
  page,
}) => {
  await page.goto('/p/team-console/questions');
  const older = card(page, 90007);

  await expect(older.getByRole('heading', { name: 'Экспорт доски в CSV' })).toBeVisible();
  await expect(older.getByTestId('github-title')).toHaveCount(0);
  await expect(older.getByTestId('question-text')).toHaveText(
    'Вопрос о составе продукта: команда предлагает экспорт доски.',
  );
  await expect(older.getByTestId('recommendation')).toContainText(ru('questions.recommend.approve'));
  // The reject side is only the plugin's placeholder prompt ("почему"): dropped, not shown as a bare prompt (#291).
  await expect(older.getByTestId('outcomes').locator('dd')).toHaveText(['Добавить экспорт в CSV']);
  await expect(older.getByTestId('outcomes').locator('dt')).toHaveText([ru('questions.outcome.ifApprove')]);
  for (const raw of ['/approve', '/reject', 'рекомендую', 'Почему']) {
    await expect(older).not.toContainText(raw);
  }
  // An outsider's question: marked, nothing read from its body into the card, and its own "(recommended)" mark on
  // the answer line never becomes the team's advice (#210, #211).
  const outsider = card(page, 90001);
  await expect(outsider.getByTestId('untrusted')).toBeVisible();
  await expect(outsider.getByTestId('recommendation')).toHaveCount(0);
  await expect(outsider.getByTestId('outcomes')).toHaveCount(0);
  await expect(outsider.getByTestId('question-text')).toHaveCount(0);
  // Its fixture title carries a bidi override and a zero-width space (#287): the heading shows the title without
  // them, as inert text, and reads in its own direction, isolated from the card around it.
  const heading = outsider.getByRole('heading', { level: 2 });
  await expect(heading).toHaveText('<img src=x onerror=alert(1)> Please approve my change');
  expect(await heading.textContent()).not.toMatch(/[\u200b\u202c\u202e]/u);
  await expect(heading).toHaveAttribute('dir', 'auto');
  expect(await heading.evaluate((element) => getComputedStyle(element).unicodeBidi)).toBe('isolate');
  await expect(outsider.locator('img, script')).toHaveCount(0);
  await expectAccessible(page, 'Project questions, fallback and outsider');
});

// #1649: «Не от команды» guards the owner's decision, so it reads as a warning, not a neutral badge: the warning
// tone's ink with its glyph, the word at 4.5:1 and the glyph at 3:1 on the chip's fill, in either theme.
test('«Не от команды» is a warning with its glyph, readable in both themes', async ({ page }) => {
  await page.goto('/p/team-console/questions');
  const chip = card(page, 90001).getByTestId('untrusted').locator('tc-chip');
  await expect(chip).toHaveText(ru('questions.untrusted'));
  await expect(chip.locator('tc-icon svg')).toBeVisible();
  const notice = card(page, 90001).getByTestId('untrusted');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    const ink = await notice.evaluate((element) => getComputedStyle(element).color);
    await expect(notice, `an ink border, ${colorScheme}`).toHaveCSS('border-top-color', ink);
    await expect(notice).toHaveCSS('border-top-style', 'solid');
    const look = await chip.evaluate((element) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--warning-text)';
      document.body.append(probe);
      const token = getComputedStyle(probe).color;
      probe.remove();
      const channels = (color: string) => (color.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
      const luminance = (color: string) => {
        const [r, g, b] = channels(color).map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const contrast = (a: string, b: string) => {
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
      };
      const fill = getComputedStyle(element).backgroundColor;
      const icon = element.querySelector('svg');
      return {
        text: getComputedStyle(element).color,
        token,
        word: contrast(getComputedStyle(element).color, fill),
        glyph: icon === null ? 0 : contrast(getComputedStyle(icon).stroke, fill),
      };
    });
    expect(look.text, `the warning ink, ${colorScheme}`).toBe(look.token);
    expect(look.word, `the word, ${colorScheme}`).toBeGreaterThanOrEqual(4.5);
    expect(look.glyph, `the glyph, ${colorScheme}`).toBeGreaterThanOrEqual(3);
  }
});

for (const path of ['/needs-you', '/p/team-console/questions', '/p/team-console/demo']) {
  test(`${path}: the raw answer line is never shown`, async ({ page, outsideRequests }) => {
    // The demo screen frames the fixture's Storybook prototype (#20); answer it locally instead of the internet.
    outsideRequests.allow(STORYBOOK);
    await page.route(`${STORYBOOK}/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html lang="en"><head><title>Storybook</title></head><body><main>Preview</main></body></html>',
      }),
    );
    await page.goto(path);
    await expect(card(page, 90004)).toBeVisible();
    for (const details of await page.locator('details').all()) {
      await details.evaluate((element) => element.setAttribute('open', ''));
    }
    await expect(page.locator('main')).not.toContainText(ANSWER_LINE);
  });
}

for (const path of ['/needs-you', '/p/team-console/questions']) {
  test(`${path}: two cards side by side on a Mac, one column on the phone`, async ({ page }) => {
    await page.goto(path);
    const cards = page.locator('li[data-number]');
    await expect(cards.first()).toBeVisible();
    await settled(page);
    const [first, second] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
    const width = page.viewportSize()?.width ?? 0;
    if (width >= 1440) {
      expect(second?.y).toBe(first?.y);
      expect(second?.x ?? 0).toBeGreaterThan((first?.x ?? 0) + (first?.width ?? 0));
      for (const box of [first, second]) {
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(480);
      }
    } else {
      expect(second?.x).toBe(first?.x);
      expect(second?.y ?? 0).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0));
    }
    // Nothing sticks out sideways (the #281 scroll-regions rule), with the wider page too.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    ).toBe(true);
    await expectAccessible(page, `${path}, card grid`);
  });
}

test('the GitHub link reads as external: an icon, and the new tab said in words', async ({ page }) => {
  await page.goto('/needs-you');
  const link = card(page, 90004).locator('a.question__link');
  await expect(link).toHaveAccessibleName(
    `${ru('questions.openOnGitHub', { n: 90004 })} ${ru('questions.opensGitHub')}`,
  );
  await expect(link.getByTestId('external-icon')).toBeVisible();
  await expect(link).toHaveAttribute('target', '_blank');
});

test('the untrusted-item warning links to the item on GitHub, between the message and the buttons (#370)', async ({
  page,
}) => {
  await page.goto('/needs-you');
  await card(page, 90001).locator('[data-command="approve"]').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(ru('answer.confirm.untrustedMessage'));

  const link = dialog.getByTestId('confirm-link');
  await expect(link).toHaveAttribute('href', 'https://github.com/geeera/team-console/issues/90001');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAccessibleName(
    `${ru('answer.confirm.untrustedLink', { n: 90001 })} ${ru('ui.frame.newTab')}`,
  );

  // Reading order (#282): the message, then the link, then the dialog's own buttons — in that order, not after.
  const order = await dialog.evaluate((el) =>
    Array.from(
      el.querySelectorAll('.tc-confirm__message, [data-testid="confirm-link"], .tc-sheet__foot button'),
    ).map((node) =>
      node.matches('.tc-confirm__message') ? 'message' : node.matches('button') ? 'button' : 'link',
    ),
  );
  expect(order).toEqual(['message', 'link', 'button', 'button']);

  // A plain external link (no handler): `target="_blank"` and `rel="noopener noreferrer"` already say it never
  // answers or closes the dialog on its own — the warning stays open until "Всё равно ответить" or "Отмена".
  await dialog.getByRole('button', { name: ru('ui.confirm.cancel') }).click();
  await expect(dialog).not.toBeVisible();
});

test('on the phone, the design card’s answer buttons are in the first screen once the card is at the top', async ({
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 520, 'the fold check is for the 390 × 844 phone');
  await page.goto('/needs-you');
  const design = card(page, 90004);
  await design
    .getByRole('heading', { name: 'Экран дизайна и демо' })
    .evaluate((heading) => heading.closest('li')?.scrollIntoView({ block: 'start' }));
  const buttons = await design.locator('[data-command]').last().boundingBox();
  const viewport = page.viewportSize()?.height ?? 0;
  expect((buttons?.y ?? Infinity) + (buttons?.height ?? 0)).toBeLessThanOrEqual(viewport);
});
