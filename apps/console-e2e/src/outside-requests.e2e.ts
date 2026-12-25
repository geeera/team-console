import type { Page, TestInfoError } from '@playwright/test';
import { expect, test } from './support/fixtures';

/**
 * The request guard itself (`outsideRequests` in `support/fixtures.ts`): it must report what really leaves the app
 * origin, and nothing else.
 */

// Never resolves (RFC 2606), so no case here can reach the network.
const OUTSIDE = 'https://outside.invalid';
const PROBE_PAGE = '/__outside-requests/page';
const PROBE_REDIRECT = '/__outside-requests/redirect';

/**
 * A blank page on the app origin, without the app's own requests or its CSP. `PROBE_REDIRECT` answers with a redirect
 * to another origin; `redirected` resolves as that answer goes out.
 */
async function openProbePage(page: Page): Promise<{ redirected: Promise<void> }> {
  let answered: () => void = () => undefined;
  const redirected = new Promise<void>((resolve) => {
    answered = resolve;
  });
  await page.route(`**${PROBE_REDIRECT}`, (route) => {
    const fulfilled = route.fulfill({ status: 302, headers: { Location: `${OUTSIDE}/redirected` } });
    answered();
    return fulfilled;
  });
  await page.route(`**${PROBE_PAGE}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>probe</title>',
    }),
  );
  await page.goto(PROBE_PAGE);
  return { redirected };
}

// #1589: Chromium announces the target of a redirect the page does not follow, and Playwright reports it once
// interception is off. Nothing left the origin, so the guard must have finished by then.
test('ignores a redirect the page does not follow, answered as the test ends', async ({ page }) => {
  const { redirected } = await openProbePage(page);

  await page.evaluate((url) => void fetch(url, { redirect: 'manual' }), PROBE_REDIRECT);
  // Waiting for the response here would let the announcement arrive while interception is still on.
  await redirected;
});

const leaving = [
  { name: 'a request made to another origin', url: `${OUTSIDE}/direct`, reported: `${OUTSIDE}/direct` },
  {
    name: 'a redirect the page follows to another origin',
    url: PROBE_REDIRECT,
    reported: `${OUTSIDE}/redirected`,
  },
];

for (const { name, url, reported } of leaving) {
  test.describe(name, () => {
    // The second test reads the errors of the first, teardown included.
    test.describe.configure({ mode: 'serial' });
    let errors: TestInfoError[] = [];

    test('fails the test', async ({ page }) => {
      test.fail();
      errors = test.info().errors;
      await openProbePage(page);

      const sent = page.waitForEvent('requestfailed', (request) => request.url() === reported);
      await page.evaluate((target) => void fetch(target).catch(() => undefined), url);
      await sent;
    });

    // `test.fail()` above passes on any error, so the reason is checked here.
    test('is reported by the guard, and nothing else is wrong', () => {
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toContain('requests that left the app origin');
      expect(errors[0]?.message).toContain(`GET ${reported}`);
    });
  });
}
