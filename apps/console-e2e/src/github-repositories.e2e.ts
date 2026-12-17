import type { Page } from '@playwright/test';
import {
  INSTALLATION_REPOSITORIES_URL,
  type InstallationRepositoriesDto,
  type InstallationRepositoryDto,
} from '@shared/contracts';
import { expectSetupChecklistWithNoDialog } from './support/add-flow';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { apiClient, seed } from './support/stack';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * #194 on the mock stack: the Add project sheet (#1423 O2, opened from All projects) lists the repositories of the
 * owner's installation that can still be added (fixtures on installation 1001: team-console registered, so not listed;
 * private-product and no-yml addable), and Add runs #24's check in its own kit Sheet over it.
 */
test.describe.configure({ mode: 'serial' });

const addProjectSheet = (page: Page) => page.getByRole('dialog', { name: ru('shell.addProject') });
const section = (page: Page) => addProjectSheet(page).getByTestId('github-repositories');
const row = (page: Page, fullName: string) => section(page).locator(`[data-repo="${fullName}"]`);
const sheet = (page: Page) => page.getByRole('dialog').filter({ has: page.getByTestId('add-sheet') });
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

/** All projects, then its one GitHub line (#1423 O2), which opens the Add project sheet with the list. */
async function openAddProject(page: Page): Promise<void> {
  await page.goto('/overview');
  await page.getByTestId('overview-github-line').click();
  await expect(addProjectSheet(page)).toBeVisible();
}

async function projectSlugs(stack: Parameters<typeof seed>[0]): Promise<string[]> {
  const api = await apiClient(stack);
  try {
    const response = await api.get('/api/v1/projects');
    const body = (await response.json()) as { slug: string }[];
    return body.map((project) => project.slug).sort();
  } finally {
    await api.dispose();
  }
}

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
});

test('lists the repositories that can still be added, each with its marker; a project is not offered again', async ({
  page,
}) => {
  await openAddProject(page);

  await expect(
    section(page).getByRole('heading', { level: 3, name: ru('overview.repos.title') }),
  ).toBeVisible();
  await expect(row(page, 'geeera/team-console')).toHaveCount(0);
  for (const fullName of ['geeera/no-yml', 'geeera/private-product']) {
    await expect(
      row(page, fullName).getByRole('button', { name: ru('overview.repos.row.addAria', { repo: fullName }) }),
    ).toBeVisible();
    await expect(row(page, fullName)).toContainText(ru('overview.repos.row.private'));
  }
  await expectAccessible(page, 'Add project sheet with Available on GitHub');
});

test('Add without project.yml: step 3 Missing, nothing saved, the row says why', async ({ page, stack }) => {
  await openAddProject(page);
  const add = row(page, 'geeera/no-yml').getByRole('button', {
    name: ru('overview.repos.row.addAria', { repo: 'geeera/no-yml' }),
  });
  await add.click();

  await expect(sheet(page)).toBeVisible();
  // The sheet opens on its title; the mock answers at once, so focus is already on the result heading below.
  await expect(sheet(page)).toHaveAccessibleName(ru('overview.repos.sheet.title', { repo: 'geeera/no-yml' }));
  const result = sheet(page).getByTestId('add-result');
  await expect(result).toContainText(ru('settings.add.refused.title'));
  await expect(result).toContainText(ru('settings.add.refused.body'));
  await expect(sheet(page).locator('[data-step="yml"] [data-testid="step-state"]')).toHaveText(
    ru('settings.step.missing'),
  );
  await expect(result.getByRole('heading')).toBeFocused();
  await expectAccessible(page, 'Add sheet, project.yml missing');

  await sheet(page).getByTestId('sheet-close').click();
  await expect(sheet(page)).toBeHidden();
  await expect(add).toBeFocused();
  await expect(row(page, 'geeera/no-yml').getByTestId('repo-not-added')).toContainText(
    ru('overview.repos.row.notAdded', { n: 3 }),
  );
  expect(await projectSlugs(stack)).toEqual(['team-console']);
});

test('a successful Add: Done, the row turns "Project" and the project is in the switcher', async ({
  page,
  stack,
}) => {
  await openAddProject(page);
  await row(page, 'geeera/private-product')
    .getByRole('button', { name: ru('overview.repos.row.addAria', { repo: 'geeera/private-product' }) })
    .click();

  await expect(sheet(page).getByTestId('add-result')).toBeVisible();
  await expectAccessible(page, 'Add sheet, added');
  await sheet(page)
    .getByRole('button', { name: ru('overview.repos.sheet.done') })
    .click();
  await expect(sheet(page)).toBeHidden();

  const link = row(page, 'geeera/private-product').getByRole('link', {
    name: ru('overview.repos.row.projectAria', { repo: 'geeera/private-product' }),
  });
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute('href', '/settings/projects/private-product');
  expect(await projectSlugs(stack)).toEqual(['private-product', 'team-console']);

  // The tiles behind the sheet have it too, without a reload (#242).
  await page.keyboard.press('Escape');
  await expect(addProjectSheet(page)).toBeHidden();
  await expect(page.getByTestId('count')).toHaveText(ru('overview.count.few', { n: 2 }));
  await expect(page.locator('[data-testid="overview-row"][data-project="private-product"]')).toBeVisible();

  // The switcher has it without a reload.
  if (isPhone(page)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await expect(page.getByRole('dialog').locator('tc-project-switcher')).toContainText(/private/i);
  } else {
    await expect(page.locator('tc-project-switcher')).toContainText(/private/i);
  }
});

test('#1423: «Открыть настройку» after an Add lands on the checklist with both sheets closed', async ({
  page,
}) => {
  await openAddProject(page);
  await row(page, 'geeera/private-product')
    .getByRole('button', { name: ru('overview.repos.row.addAria', { repo: 'geeera/private-product' }) })
    .click();
  await expect(sheet(page).getByTestId('add-result')).toBeVisible();

  await sheet(page).getByTestId('sheet-open-setup').click();
  await expectSetupChecklistWithNoDialog(page, 'private-product');
  await expectAccessible(page, 'Setup checklist after Open setup');
});

test('#1423: the row’s «Проект ›» after an Add lands on the checklist with the Add project sheet closed', async ({
  page,
}) => {
  await openAddProject(page);
  await row(page, 'geeera/private-product')
    .getByRole('button', { name: ru('overview.repos.row.addAria', { repo: 'geeera/private-product' }) })
    .click();
  await sheet(page)
    .getByRole('button', { name: ru('overview.repos.sheet.done') })
    .click();
  await expect(sheet(page)).toBeHidden();

  await row(page, 'geeera/private-product')
    .getByRole('link', { name: ru('overview.repos.row.projectAria', { repo: 'geeera/private-product' }) })
    .click();
  await expectSetupChecklistWithNoDialog(page, 'private-product');
});

test('#278: private repositories from GitHub are marked, and the missing step links to GitHub and refreshes', async ({
  page,
}) => {
  await openAddProject(page);
  for (const fullName of ['geeera/private-product', 'geeera/no-yml']) {
    await expect(row(page, fullName).locator('.repo__private')).toHaveText(ru('overview.repos.row.private'));
  }
  await expect(row(page, 'geeera/team-console').locator('.repo__private')).toHaveCount(0);

  const step = section(page).getByRole('region', { name: ru('overview.repos.missing.title') });
  await expect(step).toBeVisible();
  const link = step.getByRole('link', { name: new RegExp(ru('overview.repos.missing.action')) });
  await expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/1001');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expectAccessible(page, 'Add project sheet with the missing-repository step');

  const refresh = step.getByRole('button', { name: ru('overview.repos.missing.refresh') });
  const fresh = page.waitForRequest(
    (sent) =>
      new URL(sent.url()).pathname === '/api/v1/github/installation/repositories' &&
      new URL(sent.url()).search === '?fresh=1',
  );
  await refresh.click();
  await fresh;
  await expect(refresh).toBeFocused();
  await expect(row(page, 'geeera/private-product')).toBeVisible();
});

test('#348: a private repository wears a lock badge with a hint, and rows new after «Обновить» lay out one by one', async ({
  page,
}) => {
  const arrivals: InstallationRepositoryDto[] = [
    { fullName: 'geeera/fresh-one', private: true, registration: { state: 'none' } },
    { fullName: 'geeera/fresh-two', private: false, registration: { state: 'none' } },
  ];
  // Only the owner's «Обновить» (`?fresh=1`) brings the two new repositories; the first load is the stack's own list.
  await page.route(`**${INSTALLATION_REPOSITORIES_URL}*`, async (route) => {
    const fetched = await fetchRoute(route);
    if (new URL(route.request().url()).search !== '?fresh=1') {
      await route.fulfill(forwarded(fetched));
      return;
    }
    const body = fetched.json() as InstallationRepositoriesDto;
    await route.fulfill({
      response: fetched.response,
      json: { ...body, repositories: [...body.repositories, ...arrivals] },
    });
  });
  await openAddProject(page);

  const lock = row(page, 'geeera/private-product').locator('tc-icon-badge.repo__private');
  await expect(lock).toHaveAttribute('title', ru('overview.repos.row.private'));
  await expect(lock).toContainText(ru('overview.repos.row.private'));
  await expect(row(page, 'geeera/fresh-one')).toHaveCount(0);
  await expect(section(page).locator('.repo--new'), 'the first list lays out nothing').toHaveCount(0);

  await section(page).getByTestId('repos-refresh').click();

  const first = row(page, 'geeera/fresh-one');
  const second = row(page, 'geeera/fresh-two');
  await expect(first).toBeVisible();
  await expect(first).toHaveClass(/repo--new/);
  await expect(second).toHaveClass(/repo--new/);
  await expect(first).toHaveCSS('animation-delay', '0s');
  await expect(second).toHaveCSS('animation-delay', '0.03s');
  await expect(row(page, 'geeera/private-product')).not.toHaveClass(/repo--new/);
  await expect(first.locator('tc-icon-badge.repo__private')).toBeVisible();
  await expectAccessible(page, 'Add project sheet with new repositories after a refresh');
});

/**
 * #374: within GitHub's 100 characters with its suffix (the client drops a longer name as not a repository). The
 * full-width page frame (#1423) gives a row more room at 1440 px than such a name needs, so the desktop case runs at
 * `NARROW_DESKTOP_WIDTH`, the narrowest width that keeps the sidebar layout, where the name still overflows.
 */
const LONG_NAME = `a-really-long-repository-name-to-check-wrapping-${'x'.repeat(40)}`;
const NARROW_DESKTOP_WIDTH = 900;
// Projects already in the console are not listed in the sheet (#1423 O2), so only an addable row is long here.
const LONG_ROWS: readonly InstallationRepositoryDto[] = [
  { fullName: `geeera/${LONG_NAME}-add`, private: true, registration: { state: 'none' } },
];

for (const colorScheme of ['light', 'dark'] as const) {
  test(`#374: a long repository name ends in an ellipsis before Add (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const viewport = page.viewportSize();
    if (viewport && viewport.width > NARROW_DESKTOP_WIDTH) {
      await page.setViewportSize({ width: NARROW_DESKTOP_WIDTH, height: viewport.height });
    }
    // The installation's list is stretched in the browser: the api's mock repositories stay as other specs expect.
    await page.route(`**${INSTALLATION_REPOSITORIES_URL}*`, async (route) => {
      const fetched = await fetchRoute(route);
      const body = fetched.json() as InstallationRepositoriesDto;
      await route.fulfill({
        response: fetched.response,
        json: { ...body, repositories: [...LONG_ROWS, ...body.repositories] },
      });
    });
    await openAddProject(page);
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);

    const cases = [{ fullName: LONG_ROWS[0]?.fullName ?? '', trailing: 'repo-add' }];
    for (const { fullName, trailing } of cases) {
      const name = row(page, fullName).locator('.repo__name');
      const control = row(page, fullName).getByTestId(trailing);
      await expect(name).toBeVisible();
      await expect(control).toBeVisible();
      const nameBox = await name.boundingBox();
      const controlBox = await control.boundingBox();
      expect(nameBox, `${trailing}: name box`).not.toBeNull();
      expect(controlBox, `${trailing}: control box`).not.toBeNull();
      expect(
        (nameBox?.x ?? 0) + (nameBox?.width ?? 0),
        `${trailing}: the name ends left of the control`,
      ).toBeLessThanOrEqual(controlBox?.x ?? 0);
      // Cut inside its own box (the ellipsis applies), not merely clipped by the card.
      expect(
        await name.evaluate((element) => element.scrollWidth > element.clientWidth),
        `${trailing}: the name is truncated`,
      ).toBe(true);
      await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    }
    // The Add button still names the whole repository.
    await expect(
      row(page, LONG_ROWS[0]?.fullName ?? '').getByRole('button', {
        name: ru('overview.repos.row.addAria', { repo: LONG_ROWS[0]?.fullName ?? '' }),
      }),
    ).toBeVisible();
    await expectAccessible(page, `Add project sheet with long repository names (${colorScheme})`);
  });
}

test('the Add project entry point opens All projects with the Add project sheet (ADD_PROJECT_URL)', async ({
  page,
}) => {
  await page.goto('/needs-you');
  if (isPhone(page)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: ru('shell.addProject') })
      .click();
  } else {
    await page.getByTestId('sidebar-add-project').locator('button').click();
  }
  await expect(page).toHaveURL(/\/overview$/);
  await expect(addProjectSheet(page)).toBeVisible();
  // The sheet's own title is the h2; the list under it is an h3 (#1423 QA).
  await expect(
    addProjectSheet(page).getByRole('heading', { level: 2, name: ru('shell.addProject') }),
  ).toBeVisible();
  await expect(
    section(page).getByRole('heading', { level: 3, name: ru('overview.repos.title') }),
  ).toBeVisible();
});
