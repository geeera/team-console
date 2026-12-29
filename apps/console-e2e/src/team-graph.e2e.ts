import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { TEAM_CONFIG_SCHEMA, type TeamConfigDto } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { tabTo } from './support/keyboard';
import { switchLanguage } from './support/language';
import { claimStatus, enrolRunner, runWithDeveloper } from './support/runner';
import { seedSessionMember, signIn } from './support/session-owners';
import { seedConsoleProjects } from './support/console-project';
import { apiClient, type Stack } from './support/stack';

/**
 * The team graph (#781 S5) on the real local stack, a console-tracker project at 390 px (iphone) and 1440 px
 * (desktop): a run whose developer task a real runner (its own Ed25519 key) has claimed shows on its stages with
 * counts; a node opens its details beside the graph on a Mac and as a sheet on the iPhone, and «Настроить роль» lands
 * on that role's row in Settings › Team; the graph is one Tab stop walked by arrows in flow order. A member reads the
 * same graph with no switch and no «Настроить». The owner's quick edit (variant Б) saves a revision History lists and
 * undoes it; a second tab saving first makes the stale `If-Match` show the conflict and overwrite nothing. Under
 * reduced motion nothing on the graph animates. Every state checked passes axe.
 */

const SLUG = 'team-console';
const RUN = `/p/${SLUG}/run`;
const TEAM = `/settings/projects/${SLUG}/team`;
const TEAM_CONFIG = `/api/v1/projects/${SLUG}/team-config`;
/** The regular developers run Opus in the default preset, so choosing Sonnet is a change. */
const SONNET = 'claude-sonnet-5';

/** The stages in flow order; the iPhone puts «Вы» above the graph as the questions block instead. */
const FLOW = [
  'you',
  'pm',
  'queue',
  'orchestrator',
  'developers',
  'qa',
  'review',
  'security',
  'merge',
] as const;
type Stage = (typeof FLOW)[number];

const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name !== 'desktop';
const flowOf = (testInfo: TestInfo): readonly Stage[] =>
  isPhone(testInfo) ? FLOW.filter((stage) => stage !== 'you') : FLOW;

const graph = (page: Page): Locator => page.getByRole('group', { name: ru('teamGraph.a11y.graph') });
const node = (page: Page, stage: Stage): Locator => graph(page).locator(`[data-select="${stage}"]`);

/** The details of the open node: the side panel on a Mac, the sheet on the iPhone. */
function details(page: Page, stage: Stage, testInfo: TestInfo): Locator {
  const name = ru(`teamGraph.node.${stage}`);
  return isPhone(testInfo)
    ? page.getByRole('dialog', { name })
    : page.locator('tc-team-graph').getByRole('dialog', { name });
}

async function prepared(stack: Stack, testInfo: TestInfo): Promise<APIRequestContext> {
  await seedConsoleProjects(stack, testInfo.workerIndex);
  return apiClient(stack);
}

/** A console-tracker project whose run has one developer working and one queued, a real runner holding the task. */
async function preparedRun(stack: Stack, testInfo: TestInfo): Promise<APIRequestContext> {
  const api = await prepared(stack, testInfo);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    await runWithDeveloper(api, runner, SLUG, testInfo.workerIndex);
    return api;
  } catch (error: unknown) {
    await api.dispose();
    throw error;
  }
}

async function openGraph(page: Page): Promise<void> {
  await page.goto(RUN);
  await expect(page.getByTestId('team-graph')).toBeVisible();
  // The skeleton's nodes are disabled; the first read enables them.
  await expect(node(page, 'pm')).toBeEnabled();
}

async function stored(api: APIRequestContext): Promise<TeamConfigDto> {
  const response = await api.get(TEAM_CONFIG);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as TeamConfigDto;
}

/**
 * Animations running under `locator` at any of the next `frames` frames, by name, so a failure says which. Sampled
 * over frames rather than read once, so an animation that starts a little late is still seen.
 */
function runningAnimations(locator: Locator, frames: number): Promise<string[]> {
  return locator.evaluate(async (element, count) => {
    const seen = new Set<string>();
    for (let frame = 0; frame < count; frame += 1) {
      for (const animation of element.getAnimations({ subtree: true })) {
        if (animation.playState === 'running') {
          seen.add(animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name);
        }
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    return [...seen];
  }, frames);
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test.describe('the owner', () => {
  test.describe.configure({ timeout: 60_000 });

  test('sees the run on its stages, with counts', async ({ page, stack }, testInfo) => {
    const api = await preparedRun(stack, testInfo);
    try {
      await openGraph(page);
      const developers = node(page, 'developers');
      const workingQueued = ru('teamGraph.state.workingQueued', { running: 1, queued: 1 });
      await expect(developers).toContainText(workingQueued);
      await expect(developers).toHaveAccessibleName(new RegExp(workingQueued));
      await expect(developers).toContainText('#1');
      await expect(developers).toContainText('#2');
      await expect(node(page, 'orchestrator')).toContainText(ru('teamGraph.orch.step', { n: 1, max: 20 }));
      // The run moves: the reduced-motion case below is not checking a graph that never animates.
      await expect.poll(() => runningAnimations(page.locator('tc-team-graph'), 1)).not.toEqual([]);
      await expectAccessible(page, 'Team graph, a developer working');
    } finally {
      await api.dispose();
    }
  });

  test('walks the graph by keyboard: one Tab stop, arrows in flow order, Enter opens, Escape returns', async ({
    page,
    stack,
  }, testInfo) => {
    const api = await preparedRun(stack, testInfo);
    try {
      await openGraph(page);
      const flow = flowOf(testInfo);
      const firstStage = flow[0] ?? 'pm';
      await expect(graph(page).locator('[data-select][tabindex="0"]')).toHaveCount(1);
      await tabTo(
        page,
        node(page, firstStage),
        page.getByTestId('run-view-switch').getByRole('radio', { name: ru('teamGraph.view.graph') }),
      );
      for (const stage of flow.slice(1)) {
        await page.keyboard.press('ArrowRight');
        await expect(node(page, stage)).toBeFocused();
      }
      await page.keyboard.press('Home');
      await expect(node(page, firstStage)).toBeFocused();
      await page.keyboard.press('End');
      await expect(node(page, 'merge')).toBeFocused();
      // The next Tab leaves the graph: the stages are not Tab stops of their own.
      await page.keyboard.press('Tab');
      await expect(graph(page).locator('[data-select]:focus')).toHaveCount(0);

      const developers = node(page, 'developers');
      await developers.focus();
      await page.keyboard.press('Enter');
      const panel = details(page, 'developers', testInfo);
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('team-graph-details-jobs')).toContainText(
        ru('teamGraph.item', { n: 1 }),
      );
      if (!isPhone(testInfo)) {
        await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
        await expect(developers).toHaveAttribute('aria-expanded', 'true');
      }
      await expectAccessible(page, 'Team graph, developers details');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(developers).toBeFocused();
    } finally {
      await api.dispose();
    }
  });

  test("«Настроить роль» lands on the role's row in Settings › Team, its first control focused", async ({
    page,
    stack,
  }, testInfo) => {
    const api = await preparedRun(stack, testInfo);
    try {
      await openGraph(page);
      await node(page, 'developers').click();
      await details(page, 'developers', testInfo).getByTestId('team-graph-configure').click();
      await expect(page).toHaveURL(new RegExp(`${TEAM}#role-dev$`));
      await expect(page.locator('[data-control="roles.dev.enabled"]')).toBeFocused();
      await expectAccessible(page, 'Settings › Team, from the graph');
    } finally {
      await api.dispose();
    }
  });
});

test('a member reads the graph and the details with no switch and no «Настроить»', async ({
  page,
  stack,
  context,
}, testInfo) => {
  const api = await preparedRun(stack, testInfo);
  try {
    const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
    await signIn(context, member);

    await openGraph(page);
    await expect(node(page, 'developers')).toContainText(
      ru('teamGraph.state.workingQueued', { running: 1, queued: 1 }),
    );
    await node(page, 'developers').click();
    const panel = details(page, 'developers', testInfo);
    await expect(panel.locator('[data-role="dev-heavy"]')).toContainText(ru('teamGraph.details.enabled'));
    await expect(panel.getByTestId('quick-switch')).toHaveCount(0);
    await expect(panel.getByTestId('quick-model')).toHaveCount(0);
    await expect(panel.getByTestId('quick-status')).toHaveCount(0);
    await expect(panel.getByTestId('team-graph-configure')).toHaveCount(0);
    await expect(panel.getByRole('switch')).toHaveCount(0);
    await expectAccessible(page, 'Team graph, member details');
  } finally {
    await api.dispose();
  }
});

test('quick edit: dev-heavy on is a revision History lists, Undo puts it back, and a stale tab overwrites nothing', async ({
  page,
  stack,
  context,
}, testInfo) => {
  test.setTimeout(60_000);
  const api = await prepared(stack, testInfo);
  try {
    const off = await api.put(TEAM_CONFIG, {
      data: {
        config: {
          schema: TEAM_CONFIG_SCHEMA,
          access: { source: 'api_key' },
          roles: { 'dev-heavy': { enabled: false } },
        },
      },
      headers: { 'If-Match': `"${String((await stored(api)).revision)}"` },
    });
    expect(off.status(), await off.text()).toBe(200);
    const start = (await stored(api)).revision;

    // 1. Switch dev-heavy on from the developers' details.
    await openGraph(page);
    await node(page, 'developers').click();
    const panel = details(page, 'developers', testInfo);
    const heavy = panel.locator('[data-role="dev-heavy"]');
    const toggle = heavy.getByTestId('quick-switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    const status = panel.getByTestId('quick-status');
    const heavyOn = ru('teamQuickEdit.changeEnabled', {
      role: ru('teamConfig.role.name.dev-heavy'),
      state: ru('teamConfig.value.on'),
    });
    const heavyOff = ru('teamQuickEdit.changeEnabled', {
      role: ru('teamConfig.role.name.dev-heavy'),
      state: ru('teamConfig.value.off'),
    });
    // #1547 P1-4: the landed change shows as a Receipt worded «role: on/off», not a bare «Сохранено».
    await expect(status.locator('[tc-receipt-verb]')).toHaveText(heavyOn);
    await expect(status.locator('[tc-receipt-meta]')).toHaveText(ru('teamQuickEdit.saved', { n: start + 1 }));
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    let config = await stored(api);
    expect(config.revision).toBe(start + 1);
    expect(config.resolved.roles['dev-heavy'].enabled).toBe(true);
    await expectAccessible(page, 'Team graph, quick edit saved');

    // 2. History, in another tab, lists the new revision with the quick edit's reason.
    const history = await context.newPage();
    await history.goto(TEAM);
    await history.getByTestId('team-history').click();
    const sheet = history.getByRole('dialog', { name: ru('teamConfig.history.title') });
    await expect(sheet.locator('[data-testid^="history-row-"]').first()).toHaveAttribute(
      'data-testid',
      `history-row-${String(start + 1)}`,
    );
    await expect(
      sheet.getByTestId(`history-row-${String(start + 1)}`).getByTestId('history-reason'),
    ).toHaveText(ru('teamQuickEdit.reason'));
    await history.close();

    // 3. Undo is its own revision back to off, worded the same way as the edit it reverses.
    await panel.getByTestId('quick-undo').click();
    await expect(status.locator('[tc-receipt-verb]')).toHaveText(heavyOff);
    await expect(status.locator('[tc-receipt-meta]')).toHaveText(
      ru('teamQuickEdit.undone', { n: start + 2 }),
    );
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(panel.getByTestId('quick-undo')).toHaveCount(0);
    config = await stored(api);
    expect(config.revision).toBe(start + 2);
    expect(config.resolved.roles['dev-heavy'].enabled).toBe(false);

    // 4. A second tab saves first; this tab's change over the old revision is refused and overwrites nothing.
    const second = await context.newPage();
    await openGraph(second);
    await node(second, 'developers').click();
    const secondToggle = details(second, 'developers', testInfo)
      .locator('[data-role="dev-heavy"]')
      .getByTestId('quick-switch');
    await secondToggle.click();
    const secondStatus = details(second, 'developers', testInfo).getByTestId('quick-status');
    await expect(secondStatus.locator('[tc-receipt-verb]')).toHaveText(heavyOn);
    await expect(secondStatus.locator('[tc-receipt-meta]')).toHaveText(
      ru('teamQuickEdit.saved', { n: start + 3 }),
    );
    await second.close();

    const refused = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().endsWith(TEAM_CONFIG),
    );
    // This tab still holds the undone revision: it moves the regular developers to Sonnet over it.
    const regular = panel.locator('[data-role="dev"]');
    const regularModel = config.resolved.roles.dev.model;
    expect(regularModel).not.toBe(SONNET);
    await regular
      .getByTestId('quick-model')
      .locator('label')
      .filter({ has: page.locator(`[data-model="${SONNET}"]`) })
      .click();
    expect((await refused).status()).toBe(412);
    await expect(status).toHaveText(ru('teamQuickEdit.stale'));
    // The panel shows the revision that won, and the refused choice is gone.
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(regular.locator(`[data-model="${regularModel}"]`)).toBeChecked();
    config = await stored(api);
    expect(config.revision).toBe(start + 3);
    expect(config.resolved.roles['dev-heavy'].enabled).toBe(true);
    expect(config.resolved.roles.dev.model).toBe(regularModel);
    await expectAccessible(page, 'Team graph, quick edit conflict');
  } finally {
    await api.dispose();
  }
});

/**
 * Runs in the page: the stage names in tight nodes whose words break across lines inside a word, as «Безопасност|ь»
 * (a break between words is fine). A word's own line boxes all share one top when it stays whole.
 */
function wordsBrokenInTightNames(): string[] {
  const broken: string[] = [];
  for (const name of Array.from(document.querySelectorAll<HTMLElement>('.tg-node--tight .tg-node__name'))) {
    const text = name.firstChild;
    if (!(text instanceof Text)) {
      continue;
    }
    for (const match of text.data.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      const tops = new Set(
        Array.from(range.getClientRects())
          .filter((rect) => rect.width > 0)
          .map((rect) => Math.round(rect.top)),
      );
      if (tops.size > 1) {
        const { fontSize } = getComputedStyle(name);
        broken.push(`«${match[0]}» at ${fontSize} in ${Math.round(name.getBoundingClientRect().width)} px`);
      }
    }
  }
  return broken;
}

for (const lang of ['ru', 'de'] as const) {
  test(`no stage name in a tight node breaks inside a word (${lang}, #1649)`, async ({
    page,
    stack,
  }, testInfo) => {
    test.skip(!isPhone(testInfo), "the phone's gate row is the tightest spot");
    const api = await prepared(stack, testInfo);
    try {
      if (lang !== 'ru') {
        await page.goto('/settings');
        await switchLanguage(page, lang);
      }
      await page.goto(RUN);
      await expect(page.getByTestId('team-graph')).toBeVisible();
      const tight = page.getByTestId('team-graph').locator('.tg-node--tight');
      await expect(tight.first().locator('.tg-node')).toBeEnabled();
      expect(await page.evaluate(wordsBrokenInTightNames)).toEqual([]);
    } finally {
      await api.dispose();
    }
  });
}

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('nothing on the graph animates while the run moves', async ({ page, stack }, testInfo) => {
    const api = await preparedRun(stack, testInfo);
    try {
      await openGraph(page);
      await expect(node(page, 'developers')).toContainText(
        ru('teamGraph.state.workingQueued', { running: 1, queued: 1 }),
      );
      // Half a second of frames: an animation that starts late fails it too.
      expect(await runningAnimations(page.locator('tc-team-graph'), 30)).toEqual([]);
      await expectAccessible(page, 'Team graph, reduced motion');
    } finally {
      await api.dispose();
    }
  });
});
