import type { BrowserContext, Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { deviceOf, emulatePush, pushRecord, storedPushDevices } from './support/push';
import { seedSessionOwners, signIn, type SessionOwner } from './support/session-owners';
import { addProject, apiClient, type Stack } from './support/stack';

/**
 * On-device state is kept per person: two owners take turns in one browser. The same one keeps the draft and the last
 * place, also after an expired session; the next one starts clean, with push ended and one extra page load, and works
 * normally even where the browser never lets the earlier push subscription go.
 */
const SLUG = 'team-console';
const DRAFT = 'Ann was still typing this';

let ann: SessionOwner;
let ben: SessionOwner;

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  const [first, second] = await seedSessionOwners(stack, ['ann', 'ben']);
  if (first === undefined || second === undefined) {
    throw new Error('two owners are needed');
  }
  [ann, ben] = [first, second];
  const api = await apiClient(stack);
  try {
    await addProject(api, `geeera/${SLUG}`);
  } finally {
    await api.dispose();
  }
});

const field = (page: Page) => page.getByTestId('chat-field');
const personState = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('tc.person.'))
      .map((key) => localStorage.getItem(key) ?? '')
      .join('\n'),
  );

/** Ann with push on, an unsent message typed. */
async function annTypes(stack: Stack, context: BrowserContext, page: Page, isStuck: boolean): Promise<void> {
  const device = await deviceOf(stack, ann);
  await emulatePush(context, device, { permission: 'granted', isSubscribed: true, isStuck });
  await signIn(context, ann);
  await page.goto(`/p/${SLUG}/chat`);
  await field(page).fill(DRAFT);
  await expect.poll(() => personState(page)).toContain(DRAFT);
}

/** Counts the documents the page loads from here on. */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      loads += 1;
    }
  });
  return () => loads;
}

for (const oldLook of [null, 'classic'] as const) {
  test(`the next person starts clean: no draft, no push, the device's language kept, one extra load${oldLook === null ? '' : ', an old look stored'}`, async ({
    page,
    context,
    stack,
  }) => {
    await annTypes(stack, context, page, false);
    // #1649: the language is the device's choice in its own key, written at once, as the retired look was; a look a
    // device stored before (`tc.skin.v1`) changes nothing of the change and does not outlive it.
    await page.evaluate((look) => {
      localStorage.setItem('tc.lang.v1', 'en');
      if (look !== null) {
        localStorage.setItem('tc.skin.v1', look);
      }
    }, oldLook);
    await page.reload();
    await expect(field(page), 'the same person finds the draft').toHaveValue(DRAFT);

    const loads = countLoads(page);
    await signIn(context, ben);
    await page.goto(`/p/${SLUG}/chat`);
    await expect.poll(loads).toBe(2);
    await expect(field(page)).toHaveValue('');
    expect(await personState(page)).not.toContain(DRAFT);
    expect((await pushRecord(page)).isSubscribed).toBe(false);
    expect(await storedPushDevices(stack, ann)).toBe(0);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).not.toHaveAttribute('data-skin', /.*/);
    expect(await page.evaluate(() => localStorage.getItem('tc.skin.v1'))).toBeNull();

    await page.goto('/settings');
    await expect(page.getByTestId('push-enable')).toBeVisible();
    expect(loads(), 'no load beyond the one for the change').toBe(3);
  });
}

test('an expired session gives everything back to the same person', async ({ page, context, stack }) => {
  await annTypes(stack, context, page, false);
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' }),
  );
  await page.reload();
  await expect(page.getByTestId('session-expired')).toBeVisible();
  await page.unroute('**/api/**');

  await page.getByTestId('session-sign-in').click();
  await expect(field(page)).toHaveValue(DRAFT);
  expect((await pushRecord(page)).isSubscribed).toBe(true);
});

test('the next person works normally where the earlier push cannot be ended: push off, one line why, no reload loop', async ({
  page,
  context,
  stack,
}) => {
  await annTypes(stack, context, page, true);
  await page.route('**/api/v1/push/release', (route) => route.abort());
  const loads = countLoads(page);
  await signIn(context, ben);
  await page.goto('/settings');
  const card = page.getByTestId('push-unsupported');
  await expect(card).toContainText(ru('push.unsupported.held'));
  expect(loads()).toBe(2);
  await expectAccessible(page, 'Settings with push held');

  for (let start = 1; start <= 2; start += 1) {
    await page.goto(`/p/${SLUG}/chat`);
    const text = `Ben, start ${String(start)}`;
    await field(page).fill(text);
    await expect.poll(() => personState(page)).toContain(text);
    await page.goto('/settings');
    await expect(card).toBeVisible();
  }
  expect(loads(), 'only the loads this test made itself').toBe(6);
});
