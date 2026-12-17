import type { Page, TestInfo } from '@playwright/test';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { scrollsSideways } from './support/keyboard';
import { seedSessionMember, seedSessionOwners, signIn, type SessionOwner } from './support/session-owners';
import { addProject, apiClient } from './support/stack';
import { localD1, sqlText } from './support/tracker-seed';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * «Заменено» (#1327 S5) and the log's URL filters (S3 QA, UX §5.2). The owner marks an earlier decision as replaced
 * by a later one in the sheet: the write is read as it passes (`page.route` + `route.fetch()`), both entries link to
 * each other at once and after a reload. A member has no action, and an entry replaced by one hidden from them says
 * so without any link. A filter the API refuses (a member's `?kind=access`, an unknown `?project=`) is dropped: the
 * rest is read and the URL is cleaned.
 */

const REPO = 'geeera/team-console';
const SLUG = 'team-console';

interface Row {
  readonly number: number;
  readonly kind: string;
  readonly said: string;
  readonly title: string;
  readonly at: string;
}

const EARLIER: Row = {
  number: 51,
  kind: 'scope',
  said: 'Берём D1 для превью',
  title: 'Где хранить превью',
  at: '2026-12-09T09:00:00.000Z',
};
const LATER: Row = {
  number: 51,
  kind: 'scope',
  said: 'Переходим на R2 для превью',
  title: 'Где хранить превью',
  at: '2026-12-09T10:00:00.000Z',
};
const SHOWN_TO_MEMBER: Row = {
  number: 53,
  kind: 'design',
  said: 'Тёмная тема по умолчанию',
  title: 'Тема интерфейса',
  at: '2026-12-09T11:00:00.000Z',
};
const OWNER_ONLY: Row = {
  number: 53,
  kind: 'money',
  said: 'Тему продаём в платном плане',
  title: 'Тема интерфейса',
  at: '2026-12-09T12:00:00.000Z',
};
const ROWS = [EARLIER, LATER, SHOWN_TO_MEMBER, OWNER_ONLY] as const;

let owner: SessionOwner;
let member: SessionOwner;

async function seedDecisions(workerIndex: number, linkedBy: string): Promise<void> {
  const values = ROWS.map((row, index) => {
    const commentId = 9500 + index;
    return `((SELECT account_id FROM projects WHERE slug = ${sqlText(SLUG)}), ${sqlText(SLUG)}, 'github', ${String(
      commentId,
    )}, ${sqlText(`https://github.com/${REPO}/issues/${String(row.number)}#issuecomment-${String(commentId)}`)}, ${String(
      row.number,
    )}, ${sqlText(row.title)}, ${sqlText(`https://github.com/${REPO}/issues/${String(row.number)}`)}, 'plain', 'approve', ${sqlText(
      row.said,
    )}, ${sqlText(JSON.stringify([row.kind]))}, ${sqlText(row.kind)}, 'owner', 'geeera', ${sqlText(row.at)}, 'github', ${sqlText(
      row.said.toLowerCase(),
    )}, ${sqlText(row.at)})`;
  });
  const idOf = (row: Row) => `(SELECT id FROM decision_log WHERE owner_said = ${sqlText(row.said)})`;
  await localD1(
    workerIndex,
    `INSERT INTO decision_log (account_id, project_slug, source, comment_id, comment_url, item_number, item_title,
       item_url, form, command, owner_said, categories, kind, decided_by_kind, decided_by, decided_at, via, search_text,
       recorded_at) VALUES ${values.join(', ')};
     INSERT INTO decision_log_links (account_id, decision_id, superseded_by, linked_by, linked_at)
       VALUES ((SELECT account_id FROM projects WHERE slug = ${sqlText(SLUG)}), ${idOf(SHOWN_TO_MEMBER)},
       ${idOf(OWNER_ONLY)}, ${sqlText(linkedBy)}, '2026-12-09T13:00:00.000Z');`,
  );
}

const entries = (page: Page) => page.getByTestId('decision-entry');
const entryOf = (page: Page, row: Row) => entries(page).filter({ hasText: row.said });
const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  [owner] = (await seedSessionOwners(stack, ['geeera'])) as [SessionOwner];
  const api = await apiClient(stack);
  try {
    await addProject(api, REPO);
  } finally {
    await api.dispose();
  }
  await seedDecisions(testInfo.workerIndex, owner.userId);
  member = await seedSessionMember(testInfo.workerIndex, 'teammate');
});

test('the owner marks a decision as replaced by a later one, and both entries link to each other', async ({
  page,
}, testInfo) => {
  await signIn(page.context(), owner);
  const writes: number[] = [];
  await page.route('**/api/v1/decisions/*/supersede', async (route) => {
    const fetched = await fetchRoute(route);
    writes.push(fetched.response.status());
    await route.fulfill(forwarded(fetched));
  });
  await page.goto('/decisions');
  await expect(entries(page)).toHaveCount(4);
  const earlier = entryOf(page, EARLIER);
  const later = entryOf(page, LATER);
  await expect(entryOf(page, SHOWN_TO_MEMBER).getByTestId('supersede-open')).toHaveCount(0);

  await earlier.getByTestId('supersede-open').click();
  const sheet = page.getByRole('dialog', { name: ru('decisions.supersede.title') });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('supersede-candidate')).toHaveCount(3);
  await expect(sheet.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(sheet.getByTestId('supersede-submit')).toHaveAttribute('aria-disabled', 'true');
  await expect(sheet.getByText(ru('decisions.supersede.confirm'))).toBeVisible();
  const candidate = sheet.getByTestId('supersede-candidate').filter({ hasText: LATER.said });
  await expect(candidate).toContainText(LATER.title);
  await expect(candidate).toContainText(ru('decisions.command.approve'));
  await expectAccessible(page, 'Supersede sheet');
  await sheet.getByRole('radio', { name: new RegExp(LATER.said) }).check();
  await page.screenshot({ path: testInfo.outputPath(`supersede-sheet-${testInfo.project.name}.png`) });
  await sheet.getByTestId('supersede-submit').click();

  await expect(sheet).toBeHidden();
  expect(writes).toEqual([201]);
  await expect(earlier.getByTestId('decision-replaced')).toBeVisible();
  await expect(earlier.getByTestId('decision-replaced-by')).toBeFocused();
  await expect(earlier.getByTestId('decision-replaced-by')).toContainText(LATER.said);
  await expect(later.getByTestId('decision-replaces')).toBeVisible();
  await expect(earlier.getByTestId('supersede-open')).toHaveCount(0);
  const [, doneTail] = ru('decisions.supersede.done', { date: '§' }).split('§');
  await expect(page.getByTestId('decisions-status')).toContainText(doneTail ?? '');
  expect(await scrollsSideways(page)).toBe(false);
  await earlier.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath(`supersede-pair-${testInfo.project.name}.png`),
    fullPage: !isPhone(testInfo),
  });

  await page.reload();
  await expect(entryOf(page, EARLIER).getByTestId('decision-replaced-by')).toContainText(LATER.said);
  await expect(entryOf(page, LATER).getByTestId('decision-replaces')).toBeVisible();
  await expect(entryOf(page, EARLIER).getByTestId('supersede-open')).toHaveCount(0);
  await expectAccessible(page, 'Decisions, linked pair');
});

test('a member has no «Заменено» action and sees a hidden replacement without any link', async ({
  page,
  context,
}) => {
  await signIn(context, member);
  await page.goto('/decisions');
  await expect(entries(page)).toHaveCount(3);
  await expect(page.getByTestId('supersede-open')).toHaveCount(0);
  const replaced = entryOf(page, SHOWN_TO_MEMBER);
  await expect(replaced.getByTestId('decision-replaced-hidden')).toHaveText(ru('decisions.replaced.hidden'));
  await expect(replaced.getByTestId('decision-replaced-hidden').locator('a')).toHaveCount(0);
  await expect(page.getByText(OWNER_ONLY.said)).toHaveCount(0);
  await expectAccessible(page, 'Decisions, member, hidden replacement');
});

test('a member’s owner-only kind in the URL is dropped: the rest is read and the URL cleaned', async ({
  page,
  context,
}) => {
  await signIn(context, member);
  await page.goto(`/decisions?kind=access&project=${SLUG}`);
  await expect(entries(page)).toHaveCount(3);
  await expect(page).toHaveURL(new RegExp(`/decisions\\?project=${SLUG}$`));
  await expect(page).not.toHaveURL(/kind=/);
  await expect(page.getByTestId('decisions-forbidden')).toHaveCount(0);
});

test('an unknown project in the URL is dropped instead of a «Повторить» that never succeeds', async ({
  page,
}) => {
  await signIn(page.context(), owner);
  await page.goto('/decisions?project=no-such-project&kind=design');
  await expect(entries(page)).toHaveCount(1);
  await expect(page).toHaveURL(/\/decisions\?kind=design$/);
  await expect(page.getByRole('button', { name: ru('answer.error.retry') })).toHaveCount(0);
});

test('an unknown epic in the URL is dropped like an unknown project', async ({ page }) => {
  await signIn(page.context(), owner);
  await page.goto(`/decisions?project=${SLUG}&epic=9999`);
  await expect(entries(page)).toHaveCount(4);
  await expect(page).toHaveURL(new RegExp(`/decisions\\?project=${SLUG}$`));
  await expect(page.getByTestId('decisions-forbidden')).toHaveCount(0);
});
