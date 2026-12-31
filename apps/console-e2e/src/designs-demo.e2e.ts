import { commandLines } from '@shared/owner-grammar';
import type { Page, Request } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { fakeComments, seed } from './support/stack';

/**
 * Designs and demo (#20) on the fixture repository: the designs waiting for approval (#90004 with a Storybook
 * prototype and hostile markdown, #90006 with a prototype off the allow-list) and the open demo (#90005, a link-only stage),
 * answered in place. Frames load only from the project's embed origins, which the test serves locally; any other
 * request off the app origin fails the test.
 */
test.describe.configure({ mode: 'serial' });

const STORYBOOK = 'https://team-console-storybook.pages.dev';
const STAGE = 'https://team-console-stage.geeera.workers.dev';
const SECTION = '/p/team-console/demo';

const card = (page: Page, issue: number) => page.locator(`li[data-number="${issue}"]`);
const isAnswerPost = (request: Request): boolean =>
  request.method() === 'POST' && /\/api\/v1\/projects\/[^/]+\/issues\/\d+\/answer$/.test(request.url());

function recordAnswerPosts(page: Page): Request[] {
  const posts: Request[] = [];
  page.on('request', (request) => {
    if (isAnswerPost(request)) {
      posts.push(request);
    }
  });
  return posts;
}

/** Answers the one embed origin with a small accessible page instead of the internet; stage is never requested. */
async function servePreviews(page: Page, allow: (origin: string) => void): Promise<void> {
  for (const [origin, name] of [[STORYBOOK, 'Storybook']] as const) {
    allow(origin);
    await page.route(`${origin}/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en"><head><title>${name}</title></head><body><main><h1>${name} preview</h1></main></body></html>`,
      }),
    );
  }
}

async function openSection(page: Page): Promise<void> {
  await page.goto(SECTION);
  await expect(card(page, 90004)).toBeVisible();
}

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

test('lists the designs waiting for approval and the open demo, with previews only from allowed origins', async ({
  page,
  outsideRequests,
}) => {
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  await openSection(page);

  // Inbox order: the release decision first, then the designs; nothing else of the inbox.
  await expect(page.locator('li[data-number]')).toHaveCount(3);
  expect(
    await page
      .locator('li[data-number]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-number'))),
  ).toEqual(['90005', '90004', '90006']);
  await expect(page.getByRole('list', { name: ru('review.listLabel') })).toBeVisible();

  const design = card(page, 90004);
  const frame = design.locator('iframe');
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveAttribute('src', `${STORYBOOK}/iframe.html?id=kit-callout--tones&viewMode=story`);
  await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  const sandbox = (await frame.getAttribute('sandbox')) ?? '';
  expect(sandbox.split(/\s+/).sort()).toEqual(
    [
      'allow-forms',
      'allow-popups',
      'allow-popups-to-escape-sandbox',
      'allow-same-origin',
      'allow-scripts',
    ].sort(),
  );
  await frame.scrollIntoViewIfNeeded();
  await expect(
    design.frameLocator('iframe').getByRole('heading', { name: 'Storybook preview' }),
  ).toBeVisible();

  // The hostile part of the body: no element of it survives, the javascript: link has no target.
  const markdown = design.getByTestId('markdown');
  // The renderer arrives lazily; wait for the rendered prose, not the plain-text stand-in.
  await expect(markdown.locator('div.tc-markdown')).toBeVisible();
  await expect(markdown.locator('img, script, iframe, [onerror]')).toHaveCount(0);
  // #189: a refused image is named in the interface language.
  await expect(markdown).toContainText(ru('ui.markdown.image'));
  await expect(markdown).not.toContainText(/\bimage\b/);
  await expect(markdown.getByText('ссылка')).toBeVisible();
  expect(await markdown.locator('a:not([href])').count()).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  for (const link of await markdown.locator('a[href^="https:"]').all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }

  // A prototype off the allow-list is a note with a link, never a frame.
  const offList = card(page, 90006);
  await expect(offList.locator('iframe')).toHaveCount(0);
  await expect(offList.getByTestId('frame-refused')).toContainText(ru('ui.frame.refusedTitle'));
  const open = offList.getByTestId('frame-open');
  await expect(open).toHaveAttribute('href', 'https://storify-proto.pages.dev/onboarding');
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(open).toHaveAttribute('target', '_blank');

  // Stage is link-only (behind Cloudflare Access; owner decision 2026-10-05): a note and Open, never a blank frame.
  const demo = card(page, 90005);
  await expect(demo.getByTestId('frame-refused')).toBeVisible();
  await expect(demo.locator('iframe')).toHaveCount(0);
  await expect(demo.getByTestId('frame-open')).toHaveAttribute('href', `${STAGE}/`);
  // #1649: the external mark stays on the line of «…вкладке», never alone on a line of its own.
  const markOffItsWord = await demo.getByTestId('frame-open').evaluate((link) => {
    const label = link.querySelector('.tc-frame__open-label');
    const mark = link.querySelector('tc-icon')?.getBoundingClientRect();
    if (label?.firstChild === null || label === null || mark === undefined) {
      return 'no label or mark';
    }
    const range = document.createRange();
    range.selectNodeContents(label.firstChild);
    const lines = Array.from(range.getClientRects());
    const last = lines[lines.length - 1];
    const middle = mark.top + mark.height / 2;
    return last !== undefined && middle >= last.top && middle <= last.bottom
      ? ''
      : `mark at ${Math.round(middle)}, last word's line ${Math.round(last?.top ?? 0)}–${Math.round(last?.bottom ?? 0)}`;
  });
  expect(markOffItsWord).toBe('');
  await expect(demo.getByTestId('markdown').locator('table td').first()).toHaveText('e2e');

  // Fits the phone: nothing widens the page past the viewport.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectAccessible(page, 'Designs and demo');
});

/** Script responses the page loads from now on, with their text. */
function recordScripts(page: Page): Promise<string>[] {
  const scripts: Promise<string>[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() === 'script') {
      scripts.push(response.text().catch(() => ''));
    }
  });
  return scripts;
}

// A string only DOMPurify's bundle contains.
const SANITISER_MARK = 'ALLOWED_URI_REGEXP';

test('Questions and Needs you never download the markdown renderer; Designs and demo does', async ({
  page,
  outsideRequests,
}) => {
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  const scripts = recordScripts(page);
  await page.goto('/needs-you');
  await expect(page.locator('li[data-number="72"]')).toBeVisible();
  await page.goto('/p/team-console/questions');
  await expect(page.locator('li[data-number="90004"]')).toBeVisible();
  expect((await Promise.all(scripts)).some((text) => text.includes(SANITISER_MARK))).toBe(false);

  await page.goto(SECTION);
  await expect(card(page, 90004).locator('div.tc-markdown')).toBeVisible();
  expect((await Promise.all(scripts)).some((text) => text.includes(SANITISER_MARK))).toBe(true);
});

test.describe('dark theme', () => {
  test.use({ colorScheme: 'dark' });

  test('axe: Designs and demo', async ({ page, outsideRequests }) => {
    await servePreviews(page, (origin) => outsideRequests.allow(origin));
    await openSection(page);
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
    await expectAccessible(page, 'Designs and demo (dark)');
  });
});

test('approves a design in one tap: exactly one /approve comment', async ({
  page,
  stack,
  outsideRequests,
}) => {
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  const before = await fakeComments(stack, 90004);
  const posts = recordAnswerPosts(page);
  await openSection(page);

  await card(page, 90004).locator('[data-command="approve"]').click();

  // «Демо» lists what still waits: the answered card leaves it, its receipt lives on «Вопросы» (#328).
  await expect(card(page, 90004)).toHaveCount(0);
  await expect(page.locator('tc-receipt')).toHaveCount(0);
  expect(posts).toHaveLength(1);
  const after = await fakeComments(stack, 90004);
  expect(after).toHaveLength(before.length + 1);
  expect(after.at(-1)?.author).toBe('geeera');
  expect(commandLines(after.at(-1)?.body ?? '')).toEqual([{ command: 'approve', text: '' }]);
});

test('rejects a design only with a reason, from the keyboard', async ({ page, stack, outsideRequests }) => {
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  const before = await fakeComments(stack, 90006);
  const posts = recordAnswerPosts(page);
  await openSection(page);

  await card(page, 90006).locator('[data-command="reject"]').focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText(ru('answer.reason.title.reject'));
  await sheet.getByRole('button', { name: ru('answer.reason.submit.reject') }).click();
  await expect(sheet).toContainText(ru('answer.reason.required'));
  expect(posts, 'no reason, no comment').toHaveLength(0);
  await expectAccessible(page, 'Designs and demo, reason sheet');

  await sheet.getByRole('textbox').fill('Прототип должен быть в Storybook проекта');
  await sheet.getByRole('button', { name: ru('answer.reason.submit.reject') }).focus();
  await page.keyboard.press('Enter');

  await expect(card(page, 90006)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  const after = await fakeComments(stack, 90006);
  expect(after).toHaveLength(before.length + 1);
  expect(commandLines(after.at(-1)?.body ?? '')).toEqual([
    { command: 'reject', text: 'Прототип должен быть в Storybook проекта' },
  ]);
});

test('go asks for confirmation first, then writes exactly one /go', async ({
  page,
  stack,
  outsideRequests,
}) => {
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  const before = await fakeComments(stack, 90005);
  const posts = recordAnswerPosts(page);
  await openSection(page);
  const demo = card(page, 90005);
  await expect(demo.locator('[data-command]')).toHaveText([
    ru('answer.command.go'),
    ru('answer.command.no-go'),
    ru('answer.command.override'),
  ]);

  await demo.locator('[data-command="go"]').click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(ru('answer.confirm.goTitle'));
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  expect(posts, 'nothing is sent when the owner backs out').toHaveLength(0);

  await demo.locator('[data-command="go"]').click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: ru('answer.command.go') })
    .click();

  // #361: the release card is sealed with the day before it folds away.
  await expect(demo.locator('.tc-card__stamp--seal .tc-card__seal-text')).toHaveText(
    new RegExp(`^${ru('questions.seal.release', { date: '@' }).replace('@', '\\d{2}\\.\\d{2}')}$`),
  );
  await expect(demo).toHaveCount(0);
  expect(posts).toHaveLength(1);
  const after = await fakeComments(stack, 90005);
  expect(after).toHaveLength(before.length + 1);
  expect(commandLines(after.at(-1)?.body ?? '')).toEqual([{ command: 'go', text: '' }]);
});

/**
 * #192 (WCAG 2.2 SC 2.4.11 Focus Not Obscured): the scroller's `scroll-padding-bottom` must keep a newly
 * focused control clear of the sticky bottom tab bar. A browser only re-scrolls on focus when the control is
 * not already "in view" by its own rules, so the viewport is first shrunk to put the button's bottom edge
 * exactly on the window's own bottom edge — on-screen by a plain viewport check whatever height the demo
 * content happens to render at, and exactly where it would sit fully hidden under the tab bar without
 * scroll-padding.
 */
test("focusing the release card's override button scrolls it clear of the sticky bottom tab bar", async ({
  page,
  outsideRequests,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the sticky bottom tab bar is the phone layout (#192)');
  await servePreviews(page, (origin) => outsideRequests.allow(origin));
  await openSection(page);

  const override = card(page, 90005).locator('[data-command="override"]');
  await expect(override).toBeVisible();
  const box = await override.boundingBox();
  if (box === null) {
    throw new Error('the override button is drawn');
  }
  const viewport = page.viewportSize();
  if (viewport === null) {
    throw new Error('a viewport is set');
  }
  await page.setViewportSize({ width: viewport.width, height: Math.ceil(box.y + box.height) });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await override.focus();
  await expect(override).toBeFocused();

  const hiddenPoint = await override.evaluate((element) => {
    const box = element.getBoundingClientRect();
    // Inset past the button's own border-radius (--r-md, 10px) so a probe does not land on the rounded
    // corner's background pixel and read as "obscured" for a reason that has nothing to do with the tab bar.
    const inset = 12;
    const points: [number, number][] = [
      [box.left + box.width / 2, box.top + box.height / 2],
      [box.left + inset, box.top + inset],
      [box.right - inset, box.top + inset],
      [box.left + inset, box.bottom - inset],
      [box.right - inset, box.bottom - inset],
    ];
    return points.find(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit === null || !element.contains(hit);
    });
  });
  expect(hiddenPoint, 'the tab bar must not cover any part of the focused button').toBeUndefined();
  await expectAccessible(page, 'Designs and demo, override button focused');
});
