import type { Page } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { pickOption } from './support/select';
import { apiClient, seed } from './support/stack';
import { createItem, localD1, sqlText, switchToConsoleTracker } from './support/tracker-seed';

/**
 * «Решения» follow-ups (#1445 S2) end to end: a `?focus=` link to an older entry opens its page, «Показать новее»
 * prepends the newer entries and a return to the tab keeps them; the task screen's «В журнале» and the Questions
 * header's «Решения проекта» land on the log filtered to them; the owner's «Без вида» lists the kindless entry.
 * More entries than one page (50), so the oldest is not on the first page.
 */

const REPO = 'geeera/team-console';
const SLUG = 'team-console';
const OLDEST_ITEM = 100;
const SCOPE_ROWS = 55;

let taskNumber = 0;
let oldestId = 0;

function rowSql(item: number, kind: string | null, said: string, at: string): string {
  const comment = 70_000 + item;
  return `((SELECT account_id FROM projects WHERE slug = ${sqlText(SLUG)}), ${sqlText(SLUG)}, 'github', ${String(
    comment,
  )}, ${sqlText(`https://github.com/${REPO}/issues/${String(item)}#issuecomment-${String(comment)}`)}, ${String(
    item,
  )}, ${sqlText(`Задача ${String(item)}`)}, ${sqlText(`https://github.com/${REPO}/issues/${String(item)}`)}, 'plain', 'approve', ${sqlText(
    said,
  )}, ${sqlText(JSON.stringify(kind === null ? [] : [kind]))}, ${kind === null ? 'NULL' : sqlText(kind)}, 'owner', 'geeera', ${sqlText(
    at,
  )}, 'github', ${sqlText(said.toLowerCase())}, ${sqlText(at)})`;
}

/** `2026-11-01T00:00:00.000Z` plus `minutes`, in the fixed-width shape 0069 holds. */
const instantOf = (minutes: number): string =>
  new Date(Date.UTC(2026, 10, 1) + minutes * 60_000).toISOString();

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, [REPO]);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    taskNumber = await createItem(api, SLUG, { title: 'Журнал из задачи', kind: 'feature' });
    const rows = Array.from({ length: SCOPE_ROWS }, (_, index) =>
      rowSql(OLDEST_ITEM + index, 'scope', `Решение номер ${String(index)}`, instantOf(index)),
    );
    rows.push(rowSql(taskNumber, null, 'Решение без вида по задаче', instantOf(SCOPE_ROWS)));
    await localD1(
      testInfo.workerIndex,
      `INSERT INTO decision_log (account_id, project_slug, source, comment_id, comment_url, item_number, item_title,
         item_url, form, command, owner_said, categories, kind, decided_by_kind, decided_by, decided_at, via,
         search_text, recorded_at) VALUES ${rows.join(', ')}`,
    );
    // Item 101's decision belongs to epic 100, which the log names by item 100's own entry.
    await localD1(
      testInfo.workerIndex,
      `UPDATE decision_log SET epic_number = ${String(OLDEST_ITEM)}, epic_checked_at = ${sqlText(instantOf(0))}
       WHERE project_slug = ${sqlText(SLUG)} AND item_number = ${String(OLDEST_ITEM + 1)}`,
    );
    const oldest = await api.get(`/api/v1/decisions?project=${SLUG}&item=${String(OLDEST_ITEM)}`);
    const body = (await oldest.json()) as { decisions: { id: number }[] };
    oldestId = body.decisions[0]?.id ?? 0;
    expect(oldestId).toBeGreaterThan(0);
  } finally {
    await api.dispose();
  }
});

const entries = (page: Page) => page.getByTestId('decision-entry');

test('a focused link opens the older entry’s page, «Показать новее» adds the newer ones and a return keeps them', async ({
  page,
}) => {
  // 56 entries and an axe pass over them on the phone run past the default timeout on a loaded machine.
  test.slow();
  await page.goto(`/decisions?focus=${String(oldestId)}`);
  await expect(entries(page).first()).toContainText('Решение номер 0');
  const newer = page.getByTestId('decisions-newer');
  await expect(entries(page)).toHaveCount(1);

  // Fifty newer entries on the first press, the last six on the second.
  await newer.click();
  await expect(entries(page)).toHaveCount(51);
  // Focus moves to the first new entry (#1478), not to <body> with the pressed button.
  await expect(entries(page).first().getByRole('heading')).toBeFocused();
  await newer.click();
  await expect(entries(page)).toHaveCount(SCOPE_ROWS + 1);
  await expect(entries(page).first()).toContainText('Решение без вида по задаче');
  await expect(newer).toHaveCount(0);
  await expect(entries(page).first().getByRole('heading')).toBeFocused();

  // A return to the tab reads the focused page again and keeps what «Показать новее» added.
  const reread = page.waitForResponse((response) => response.url().includes(`focus=${String(oldestId)}`));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await reread;
  await expect(entries(page)).toHaveCount(SCOPE_ROWS + 1);
  await expect(entries(page).first()).toContainText('Решение без вида по задаче');
  await expect(newer).toHaveCount(0);
  await expectAccessible(page, 'Decisions, focused with newer entries');
});

test('the task screen’s «В журнале» opens the log filtered to that task', async ({ page }) => {
  await page.goto(`/p/${SLUG}/t/${String(taskNumber)}`);
  await page.getByTestId('task-decision-log').click();
  await expect(page).toHaveURL(new RegExp(`/decisions\\?project=${SLUG}&item=${String(taskNumber)}$`));
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText('Решение без вида по задаче');
});

test('the Questions header’s «Решения проекта» opens the log filtered to the project', async ({ page }) => {
  await page.goto(`/p/${SLUG}/questions`);
  await page.getByTestId('questions-decision-log').click();
  await expect(page).toHaveURL(new RegExp(`/decisions\\?project=${SLUG}$`));
  await expect(page.getByRole('heading', { level: 1, name: ru('decisions.title') })).toBeAttached();
  await expect(entries(page).first()).toContainText('Решение без вида по задаче');
});

test('the owner’s «Без вида» lists the entries with no kind', async ({ page }) => {
  await page.goto('/decisions');
  await expect(entries(page).first()).toBeVisible();
  await pickOption(page.getByTestId('decisions-filter-kind'), 'none');
  await expect(page).toHaveURL(/kind=none/);
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText('Решение без вида по задаче');
});

test('the epic filter names the epic by its entry and a pick narrows the log to it', async ({ page }) => {
  await page.goto('/decisions');
  await expect(entries(page).first()).toBeVisible();
  // A grouped pick sets the project too, so the picker then holds the bare number (not `pickOption`'s value check).
  const picker = page.getByTestId('decisions-filter-epic');
  await picker.click();
  await page
    .getByRole('listbox')
    .locator(`[role="option"][data-value="${SLUG}/${String(OLDEST_ITEM)}"]`)
    .click();
  await expect(picker).toHaveAttribute('data-value', String(OLDEST_ITEM));
  await expect(page).toHaveURL(new RegExp(`project=${SLUG}&epic=${String(OLDEST_ITEM)}`));
  await expect(page.getByTestId('decisions-filter-epic')).toContainText(`Задача ${String(OLDEST_ITEM)}`);
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText('Решение номер 1');
});
