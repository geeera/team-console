import type { Page, TestInfo } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { scrollsSideways } from './support/keyboard';
import { seedSessionMember, signIn } from './support/session-owners';
import { seed } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';
import { optionLabelsOf, pickOption } from './support/select';

/**
 * «Решения» (#1327 S3): the log's main flow on both layouts. The shell leads to /decisions; search finds a Russian
 * word form and keeps it in the URL across a reload; a filter combines with it and «Сбросить фильтры» clears both; a
 * member reads scope and design only, with the member copy and no owner-only kinds. Entries go straight into the
 * stack's local D1, as the writers would store them: `search_text` is what `decisionSearchTextOf` gives for each row
 * (the API spec covers the stemmer itself).
 */

const REPO = 'geeera/team-console';
const SLUG = 'team-console';

interface Row {
  readonly number: number;
  readonly kind: string;
  readonly said: string;
  readonly title: string;
  readonly searchText: string;
  readonly at: string;
}

const ROWS: readonly Row[] = [
  {
    number: 41,
    kind: 'scope',
    said: 'Берём R2 для хранилища превью',
    title: 'Где хранить превью дизайнов',
    searchText: 'бер r2 для хранилищ прев где хран дизайн 41',
    at: '2026-12-09T09:00:00.000Z',
  },
  {
    number: 42,
    kind: 'design',
    said: 'Тёмная тема по умолчанию',
    title: 'Тема интерфейса',
    searchText: 'темн тем по умолчан интерфейс 42',
    at: '2026-12-09T10:00:00.000Z',
  },
  {
    number: 43,
    kind: 'money',
    said: 'Платный план позже',
    title: 'Тарифы',
    searchText: 'платн план позж тариф 43',
    at: '2026-12-09T11:00:00.000Z',
  },
];

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';

async function seedDecisions(workerIndex: number): Promise<void> {
  const values = ROWS.map(
    (row) =>
      `((SELECT account_id FROM projects WHERE slug = ${sqlText(SLUG)}), ${sqlText(SLUG)}, 'github', ${String(
        9000 + row.number,
      )}, ${sqlText(`https://github.com/${REPO}/issues/${String(row.number)}#issuecomment-${String(9000 + row.number)}`)}, ${String(
        row.number,
      )}, ${sqlText(row.title)}, ${sqlText(`https://github.com/${REPO}/issues/${String(row.number)}`)}, 'plain', 'approve', ${sqlText(
        row.said,
      )}, ${sqlText(JSON.stringify([row.kind]))}, ${sqlText(row.kind)}, 'owner', 'geeera', ${sqlText(row.at)}, 'github', ${sqlText(
        row.searchText,
      )}, ${sqlText(row.at)})`,
  );
  await localD1(
    workerIndex,
    `INSERT INTO decision_log (account_id, project_slug, source, comment_id, comment_url, item_number, item_title,
       item_url, form, command, owner_said, categories, kind, decided_by_kind, decided_by, decided_at, via, search_text,
       recorded_at) VALUES ${values.join(', ')}`,
  );
}

async function openDecisions(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto('/overview');
  if (isPhone(testInfo)) {
    await page.getByRole('button', { name: ru('shell.openSwitcher') }).click();
    await page.getByRole('dialog').getByTestId('sheet-decisions').click();
  } else {
    await page.getByTestId('sidebar-decisions').click();
  }
  await expect(page).toHaveURL(/\/decisions$/);
  await expect(page.getByRole('heading', { level: 1, name: ru('decisions.title') })).toBeAttached();
}

const entries = (page: Page) => page.getByTestId('decision-entry');

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [REPO]);
  await seedDecisions(testInfo.workerIndex);
});

test('the owner finds a decision by a word form, keeps the search in the URL and combines a filter', async ({
  page,
}, testInfo) => {
  await openDecisions(page, testInfo);
  await expect(entries(page)).toHaveCount(3);
  await expect(entries(page).first()).toContainText('Платный план позже');
  await expect(page.getByText(ru('decisions.lead.owner'))).toBeVisible();
  await expectAccessible(page, 'Decisions');
  expect(await scrollsSideways(page)).toBe(false);

  // #1423 S10 P3-15: the banner's action ends where its padding starts, not where the capped words stop.
  const banner = page.getByTestId('import-banner');
  const gapAtEnd = await banner.evaluate((node) => {
    const action = node.querySelector('[tc-banner-actions]');
    if (action === null) throw new Error('the import banner has no action');
    const inner = node.getBoundingClientRect().right - parseFloat(getComputedStyle(node).paddingRight);
    return Math.abs(inner - action.getBoundingClientRect().right);
  });
  expect(gapAtEnd, 'the action keeps to the end of the banner').toBeLessThanOrEqual(1);

  const search = page.getByTestId('decisions-search-field').locator('input');
  await search.fill('хранилище');
  await expect(page).toHaveURL(/[?&]q=%D1%85/);
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first().getByTestId('decision-words').locator('mark')).toHaveText('хранилища');
  await expect(page.getByTestId('decisions-found')).toHaveText(ru('decisions.found', { n: 1 }));
  await expect(page.getByTestId('decisions-status')).toHaveText(ru('decisions.found', { n: 1 }));

  await page.reload();
  await expect(page.getByTestId('decisions-search-field').locator('input')).toHaveValue('хранилище');
  await expect(entries(page)).toHaveCount(1);

  await pickOption(page.getByTestId('decisions-filter-kind'), 'design');
  await expect(page).toHaveURL(/kind=design/);
  await expect(page.getByTestId('decisions-none')).toContainText(ru('decisions.none.title'));
  await expectAccessible(page, 'Decisions, nothing found');

  await page.getByTestId('decisions-reset').click();
  await expect(page).toHaveURL(/\/decisions$/);
  await expect(entries(page)).toHaveCount(3);
  await expect(page.getByTestId('decisions-search-field').locator('input')).toBeFocused();
});

test('a member reads scope and design only, with the member copy and no owner-only kinds', async ({
  page,
  context,
}, testInfo) => {
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);
  await page.goto('/decisions');
  await expect(page.getByRole('heading', { level: 1, name: ru('decisions.title') })).toBeAttached();
  await expect(entries(page)).toHaveCount(2);
  await expect(page.getByText('Платный план позже')).toHaveCount(0);
  await expect(page.getByText(ru('decisions.lead.member'))).toBeVisible();
  await expect(entries(page).first()).toContainText(ru('decisions.words.member'));
  expect(await optionLabelsOf(page.getByTestId('decisions-filter-kind'))).toEqual([
    ru('decisions.filter.kindAll'),
    ru('decisions.kind.scope'),
    ru('decisions.kind.design'),
  ]);
  await expectAccessible(page, 'Decisions, member');
});

test('#1423 S9a E2: the three filters are chips on one row, «Проект: Все», each opening its list (a sheet on the phone)', async ({
  page,
}, testInfo) => {
  await openDecisions(page, testInfo);
  await expect(entries(page)).toHaveCount(3);
  const bar = page.getByRole('group', { name: ru('decisions.filter.label') });
  const chips = bar.getByRole('combobox');
  await expect(chips).toHaveCount(3);
  const all = ru('ui.select.all');
  const project = bar.getByRole('combobox', { name: ru('decisions.filter.project') });
  await expect(project).toHaveText(
    `${ru('ui.select.chipLabel', { label: ru('decisions.filter.project') })} ${all}`,
  );
  // #1439: named once, «Проект», never «Проект:, Проект: Все».
  await expect(project).toHaveAccessibleName(ru('decisions.filter.project'));
  await expect(bar.getByRole('combobox', { name: ru('decisions.filter.epic') })).toContainText(all);
  const kind = bar.getByRole('combobox', { name: ru('decisions.filter.kind') });
  await expect(kind).toContainText(all);

  // One row of chips, as tall as one chip: the phone no longer stacks three full-width selects.
  const boxes = await chips.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().toJSON() as DOMRect),
  );
  const tops = new Set(boxes.map((box) => Math.round(box.top)));
  expect(tops.size, 'the chips share one row').toBe(1);
  const barBox = await bar.boundingBox();
  expect(barBox?.height ?? 0).toBeLessThanOrEqual(48);
  expect(await scrollsSideways(page)).toBe(false);
  await expectAccessible(page, 'Decisions, filter chips');

  // A chip opens its list: under the chip on a Mac, a bottom sheet on the phone; a pick sets the filter and the chip.
  await kind.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  if (isPhone(testInfo)) {
    await expect(page.getByRole('dialog', { name: ru('decisions.filter.kind') })).toBeVisible();
  } else {
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await expectAccessible(page, 'Decisions, a filter chip open');
  await listbox.getByRole('option', { name: ru('decisions.kind.scope') }).click();
  await expect(page).toHaveURL(/kind=scope/);
  await expect(kind).toContainText(ru('decisions.kind.scope'));
  await expect(kind.locator('xpath=ancestor::tc-select')).toHaveClass(/tc-select--on/);
  await expect(kind).toBeFocused();

  // #1439: a `?project=` no project of the list holds reads «Проект: Все», never a bare label.
  await page.goto('/decisions?project=gone');
  await expect(project).toHaveText(
    `${ru('ui.select.chipLabel', { label: ru('decisions.filter.project') })} ${all}`,
  );
  await expect(project.locator('xpath=ancestor::tc-select')).not.toHaveClass(/tc-select--on/);
});
