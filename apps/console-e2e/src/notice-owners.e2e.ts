import type { APIRequestContext, Page } from '@playwright/test';
import type { AccountNoticeListDto, PushSubscriptionRequest } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import {
  emulatePush,
  fakePushDeliveries,
  fakePushDevice,
  tapNotification,
  type FakeDelivery,
} from './support/push';
import { enrolRunner } from './support/runner';
import { ownerApiClient, seedSessionOwners, signIn, type SessionOwner } from './support/session-owners';
import { addProject, apiClient, runCron, type Stack } from './support/stack';

/**
 * Durable owner notices end to end (#793 slice 6, the acceptance criteria of the issue): a project that account-wide
 * runners start to serve becomes a notice every owner of the account sees on /notices, each with their own read state,
 * and a push to each owner's devices (generic title plus the project name, opening /notices); past five pushes an hour
 * the rest wait for the Cron's one digest. Two owners sign in with the console's own session
 * (`support/session-owners.ts`); projects and runners are added by the local stack's bypass owner.
 */

const REPO = 'geeera/team-console';
const SLUG = 'team-console';
const NOTICES = '/api/v1/notices';
const PUSH_SUBSCRIPTIONS = '/api/v1/push/subscriptions';
// The owner-approved push copy (`@worker/push` copy.ts, approved on #793 2026-11-29), which the console cannot import.
const PUSH_TITLE = 'Новый проект на общих раннерах';
const pushBodyOf = (project: string): string => `Проект «${project}»: подробности в консоли.`;

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) < 900;

function noticesEntry(page: Page): ReturnType<Page['getByTestId']> {
  return isPhone(page) ? page.getByTestId('bar-notices') : page.getByTestId('sidebar-notices');
}

/** The unread badge on the shell's Notices entry, as assistive tech reads it; 0 is no badge at all. */
async function expectUnreadBadge(page: Page, unread: 0 | 1 | 2): Promise<void> {
  const entry = noticesEntry(page);
  await expect(entry).toBeVisible();
  const label =
    unread === 1 ? ru('shell.noticesBadge.one', { n: 1 }) : ru('shell.noticesBadge.few', { n: 2 });
  if (isPhone(page)) {
    await expect(entry).toHaveAttribute('aria-label', unread === 0 ? ru('shell.noticesOpen') : label);
  } else if (unread === 0) {
    await expect(entry.locator('tc-count-badge')).toBeHidden();
  } else {
    await expect(entry.locator('tc-count-badge')).toContainText(label);
  }
}

/** A device of the fake push service stored for `owner` (its session), in Russian. */
async function deviceOf(stack: Stack, owner: SessionOwner): Promise<PushSubscriptionRequest> {
  const device = await fakePushDevice(stack);
  const api = await ownerApiClient(stack, owner);
  try {
    const stored = await api.put(PUSH_SUBSCRIPTIONS, { data: { ...device, language: 'ru' } });
    expect(stored.ok(), `PUT ${PUSH_SUBSCRIPTIONS}: ${stored.status()} ${await stored.text()}`).toBe(true);
  } finally {
    await api.dispose();
  }
  return device;
}

async function inboxOf(stack: Stack, owner: SessionOwner): Promise<AccountNoticeListDto> {
  const api = await ownerApiClient(stack, owner);
  try {
    const response = await api.get(NOTICES);
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()) as AccountNoticeListDto;
  } finally {
    await api.dispose();
  }
}

async function displayNameOf(api: APIRequestContext, slug: string): Promise<string> {
  const response = await api.get('/api/v1/projects');
  expect(response.status(), await response.text()).toBe(200);
  const projects = (await response.json()) as { slug: string; displayName: string }[];
  const project = projects.find((candidate) => candidate.slug === slug);
  if (project === undefined) {
    throw new Error(`no project ${slug} in the list`);
  }
  return project.displayName;
}

/**
 * Saves the project's access source at `revision` and answers the next one. Each move onto `subscription` with an
 * `all` runner serving is a notice of its own (a new revision, a new dedupe key).
 */
async function saveAccessSource(
  api: APIRequestContext,
  revision: number,
  source: 'api_key' | 'subscription',
): Promise<number> {
  const response = await api.put(`/api/v1/projects/${SLUG}/team-config`, {
    data: { config: { schema: 'team-config/v1', access: { source } } },
    headers: { 'If-Match': `"${String(revision)}"` },
  });
  expect(response.status(), await response.text()).toBe(200);
  return revision + 1;
}

function titlesOf(deliveries: readonly FakeDelivery[]): string[] {
  return deliveries.map((delivery) => {
    const notification = (delivery.payload as { notification?: { title?: unknown } } | null)?.notification;
    return typeof notification?.title === 'string' ? notification.title : '';
  });
}

let ann: SessionOwner;
let bob: SessionOwner;

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  [ann, bob] = (await seedSessionOwners(stack, ['ann', 'bob'])) as [SessionOwner, SessionOwner];
});

/** The bypass owner enrols a runner for every project of the account, then adds the project it will serve. */
async function addServedProject(stack: Stack): Promise<string> {
  const api = await apiClient(stack);
  try {
    await enrolRunner(api, 'all');
    await addProject(api, REPO);
    return await displayNameOf(api, SLUG);
  } finally {
    await api.dispose();
  }
}

test('a project on account-wide runners is a notice with the unread badge, and a push to every owner that opens /notices', async ({
  page,
  context,
  stack,
}) => {
  const annDevice = await deviceOf(stack, ann);
  const bobDevice = await deviceOf(stack, bob);
  const project = await addServedProject(stack);

  // Every owner's device gets one push: the generic title, the project's name and the way to /notices, nothing else.
  for (const device of [annDevice, bobDevice]) {
    await expect.poll(async () => (await fakePushDeliveries(stack, device.endpoint)).length).toBe(1);
    const [delivery] = await fakePushDeliveries(stack, device.endpoint);
    expect(delivery?.outcome).toBe('ok');
    expect(delivery?.decryptError).toBeNull();
    expect(delivery?.payload).toMatchObject({
      notification: {
        title: expect.stringContaining(PUSH_TITLE),
        body: pushBodyOf(project),
        data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/notices' } } },
      },
    });
  }

  await signIn(context, ann);
  await emulatePush(context, annDevice, { permission: 'granted', isSubscribed: true });
  await page.goto('/needs-you');
  await expectUnreadBadge(page, 1);

  // The tap on that push opens the notice list.
  await tapNotification(page, '/notices');
  await expect(page).toHaveURL(/\/notices$/);
  const card = page.getByTestId('notice-card');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('data-read', 'false');
  await expect(card).toContainText(ru('notices.kind.created.title'));
  await expect(card.getByTestId('notice-body')).toContainText(`«${project}»`);
  await expectAccessible(page, 'Notices with an unread notice');
});

test('enrolling an all-projects runner onto an existing project is one notice and one push per owner (#1085)', async ({
  page,
  context,
  stack,
}) => {
  const annDevice = await deviceOf(stack, ann);
  const bobDevice = await deviceOf(stack, bob);
  const api = await apiClient(stack);
  let project: string;
  try {
    // The project first, then the runner: it starts serving a project that already exists.
    await addProject(api, REPO);
    project = await displayNameOf(api, SLUG);
    await enrolRunner(api, 'all');
  } finally {
    await api.dispose();
  }

  for (const device of [annDevice, bobDevice]) {
    await expect.poll(async () => (await fakePushDeliveries(stack, device.endpoint)).length).toBe(1);
    const [delivery] = await fakePushDeliveries(stack, device.endpoint);
    expect(delivery?.outcome).toBe('ok');
    expect(delivery?.payload).toMatchObject({
      notification: {
        title: expect.stringContaining('Раннер получил доступ ко всем проектам'),
        body: pushBodyOf(project),
        data: { onActionClick: { default: { url: '/notices' } } },
      },
    });
  }

  await signIn(context, ann);
  await page.goto('/notices');
  const card = page.getByTestId('notice-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(ru('notices.kind.enrolled.title'));
  await expect(card.getByTestId('notice-body')).toContainText(project);
  await expectAccessible(page, 'Notices with an enrolled-runner notice');
  expect((await inboxOf(stack, bob)).unreadCount).toBe(1);
});

test('marking read is per owner and survives a reload; mark all clears the badge', async ({
  page,
  context,
  stack,
}) => {
  await addServedProject(stack);
  const api = await apiClient(stack);
  try {
    // A second notice: the project leaves the subscription and comes back to it.
    await saveAccessSource(api, await saveAccessSource(api, 0, 'api_key'), 'subscription');
  } finally {
    await api.dispose();
  }

  await signIn(context, ann);
  await page.goto('/notices');
  const cards = page.getByTestId('notice-card');
  await expect(cards).toHaveCount(2);
  await expectUnreadBadge(page, 2);

  await cards.nth(0).getByTestId('notice-mark-read').click();
  await expect(page.locator('[data-testid="notice-card"][data-read="true"]')).toHaveCount(1);
  await expectUnreadBadge(page, 1);

  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('[data-testid="notice-card"][data-read="true"]')).toHaveCount(1);
  await expectUnreadBadge(page, 1);

  await page.getByTestId('notices-mark-all').click();
  await expect(page.locator('[data-testid="notice-card"][data-read="false"]')).toHaveCount(0);
  await expect(page.getByTestId('notices-mark-all')).toHaveCount(0);
  await expectUnreadBadge(page, 0);

  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('[data-testid="notice-card"][data-read="false"]')).toHaveCount(0);
  await expectUnreadBadge(page, 0);

  // The other owner sees the same notices, still unread: read state belongs to the reader.
  expect((await inboxOf(stack, ann)).unreadCount).toBe(0);
  expect((await inboxOf(stack, bob)).unreadCount).toBe(2);
  await signIn(context, bob);
  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('[data-testid="notice-card"][data-read="false"]')).toHaveCount(2);
  await expectUnreadBadge(page, 2);
});

test('past five pushes in an hour the notices wait, and the Cron sends one digest for them', async ({
  page,
  context,
  stack,
}) => {
  const device = await deviceOf(stack, ann);
  await addServedProject(stack);
  const api = await apiClient(stack);
  try {
    // Five more notices: the project leaves the subscription and comes back to it five times.
    let revision = 0;
    for (let n = 0; n < 5; n += 1) {
      revision = await saveAccessSource(api, revision, 'api_key');
      revision = await saveAccessSource(api, revision, 'subscription');
    }
  } finally {
    await api.dispose();
  }

  // All six are notices; five were pushed one by one, the sixth waits for the digest.
  expect((await inboxOf(stack, ann)).notices).toHaveLength(6);
  await expect.poll(async () => (await fakePushDeliveries(stack, device.endpoint)).length).toBe(5);
  expect(titlesOf(await fakePushDeliveries(stack, device.endpoint))).toEqual(
    Array.from({ length: 5 }, () => expect.stringContaining(PUSH_TITLE)),
  );

  // An hour later the Cron closes the window: one digest names the held-back notice, and a second run sends nothing.
  const later = new Date(Date.now() + 61 * 60_000);
  await runCron(stack, later);
  await expect.poll(async () => (await fakePushDeliveries(stack, device.endpoint)).length).toBe(6);
  const digest = (await fakePushDeliveries(stack, device.endpoint))[5];
  expect(digest?.outcome).toBe('ok');
  expect(digest?.payload).toMatchObject({
    notification: {
      title: expect.stringContaining('1 новый проект на общих раннерах'),
      body: 'Подробности в консоли.',
      data: { onActionClick: { default: { url: '/notices' } } },
    },
  });
  await runCron(stack, new Date(later.getTime() + 5 * 60_000));
  expect(await fakePushDeliveries(stack, device.endpoint)).toHaveLength(6);

  // Nothing was hidden by the cap: the list holds all six.
  await signIn(context, ann);
  await page.goto('/notices');
  await expect(page.getByTestId('notice-card')).toHaveCount(6);
});

test('an owner with no notices sees the empty list and no badge; a failed load says so and recovers on Try again', async ({
  page,
  context,
}) => {
  await signIn(context, ann);
  await page.goto('/notices');
  await expect(page.getByTestId('notices-empty')).toContainText(ru('notices.empty'));
  await expectUnreadBadge(page, 0);

  // The list's own read fails: the error state with Try again, never an empty inbox.
  await page.route(`**${NOTICES}`, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: 'about:blank', title: 'Unavailable', status: 503 }),
    }),
  );
  await page.reload();
  const failed = page.getByTestId('notices-error');
  await expect(failed).toContainText(ru('notices.loadFailed'));
  await expect(page.getByTestId('notices-empty')).toHaveCount(0);
  await expectAccessible(page, 'Notices that failed to load');

  await page.unroute(`**${NOTICES}`);
  await failed.getByRole('button', { name: ru('ui.error.retry') }).click();
  await expect(page.getByTestId('notices-empty')).toContainText(ru('notices.empty'));
});
