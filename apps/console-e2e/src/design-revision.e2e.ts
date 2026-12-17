import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  applyDesignOps,
  checkDesignDoc,
  type ClaimResponse,
  type DesignDocument,
  type DesignRevisionDto,
} from '@shared/contracts';
import { WORKSPACE_ROOT } from './stack/workspace';
import { animationsSettled } from './support/axe';
import { canvasShot, isPhoneViewport, jumpToFeature } from './support/design-canvas';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { asRunner, claimStatus, enrolRunner, runnerJwt, type E2eRunner } from './support/runner';
import { apiClient, clearFakePulls, fakePost, seed, type Stack } from './support/stack';
import { seedSessionMember, signIn } from './support/session-owners';
import { localD1 } from './support/tracker-seed';
import { pickOption } from './support/select';
import { fetchRoute, forwarded } from './support/route-body';

/**
 * The design revision loop end to end (#1173, #780 S8): the owner edits a live frame in Правка on the design PR's
 * round and saves; a real runner (enrolled with its own key, as `chat.e2e.ts`) claims the `design-revision` job as the
 * `ui-designer`, reads the revision with its job token, commits the changed `design.json` to the PR on the fake GitHub
 * and reports `applied` — or asks a question. The owner then sees the answer, and the frame draws the new head.
 * A member sees the board and the frame read-only; the iPhone looks, selects and comments.
 *
 * The fake GitHub holds the PR (`/_fake/pulls`) and the agent's commit (`/_fake/commit`: only the changed file, laid
 * over the mock's snapshot). The push would bump the project's read epoch through GitHub's webhook; the spec bumps it
 * the same way in D1, so the board reads the new head without waiting out the 60 s list cache.
 */
test.describe.configure({ mode: 'serial' });

const REPO = 'geeera/design-board';
const SLUG = 'design-board';
const ISSUE = 781;
const ROUND = 'v4';
const DOC_PATH = `docs/design/${ISSUE}-team-graph/${ROUND}/design.json`;
const REVISIONS = `/api/v1/projects/${SLUG}/designs/${ISSUE}/revisions`;
// The PR's head before and after the designer's commit; any 40-hex sha is one the mock's snapshot answers for.
const BASE_SHA = '7810000000000000000000000000000000000781';
const APPLIED_SHA = '781a0000000000000000000000000000000a0781';

/** The round's document as the mock serves it (`libs/worker/github/fixtures/design-board.mjs`). */
function baseDocument(): DesignDocument {
  const golden: unknown = JSON.parse(
    readFileSync(
      join(WORKSPACE_ROOT, 'libs/shared/contracts/fixtures/design/781-team-graph.design.json'),
      'utf8',
    ),
  );
  const checked = checkDesignDoc({ ...(golden as object), round: ROUND });
  if (!checked.ok) throw new Error(`the golden design fixture fails its check: ${checked.reason.detail}`);
  return checked.doc;
}

async function seedDesignPr(stack: Stack, headSha: string): Promise<void> {
  await fakePost(stack, '/_fake/pulls', {
    repo: REPO,
    pulls: [
      {
        number: 785,
        title: `design(#${ISSUE}): team graph`,
        body: `Closes #${ISSUE}`,
        html_url: `https://github.com/${REPO}/pull/785`,
        draft: false,
        author_association: 'OWNER',
        user: { login: 'geeera', type: 'User' },
        state: 'open',
        head: { sha: headSha, ref: `design/${ISSUE}-team-graph`, repo: { full_name: REPO } },
      },
    ],
  });
}

const editor = (page: Page) => page.getByTestId('design-editor');
const layer = (page: Page, id: string) => editor(page).locator(`[data-layer-id="${id}"]`);
const state = (page: Page) => editor(page).getByTestId('design-edit-state');
const save = (page: Page) => editor(page).getByTestId('design-edit-save');

/**
 * Opens Правка on the feature's first live frame of the page's device, as the owner does from the keyboard. Until the
 * live document is drawn the screen opens the viewer at its snapshot, so the frame must be on the board first.
 */
async function openEditor(page: Page): Promise<void> {
  await jumpToFeature(page, SLUG, ISSUE);
  const shot = canvasShot(page, ISSUE, isPhoneViewport(page) ? 'phone' : 'mac');
  await expect(shot.locator('tc-design-renderer-frame')).toBeAttached();
  await shot.focus();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeVisible();
  await expect(editor(page).locator('[data-layer-id]').first()).toBeVisible();
  await animationsSettled(page);
}

/** The text the sandboxed renderer draws for the frame (its origin is opaque; Playwright reads it as a frame). */
async function rendererText(page: Page): Promise<string> {
  const frame = page.frames().find((candidate) => new URL(candidate.url()).pathname === '/design-renderer/');
  return frame === undefined ? '' : frame.evaluate(() => document.body.innerText);
}

/** The owner's edits on the Mac frame: a text, a prop, a reorder and a comment; then saved with a note. */
async function editAndSave(page: Page): Promise<DesignRevisionDto> {
  await layer(page, 't1').click();
  await expect(layer(page, 't1')).toHaveAttribute('aria-selected', 'true');
  const text = editor(page).locator('.de__form textarea');
  await text.fill('Команда · правка');
  // The inspector commits a text on `change`, as a person leaving the field does.
  await text.press('Tab');
  await expect(save(page)).toContainText('(1)');

  await layer(page, 'c6').click();
  await pickOption(editor(page).locator('#de-prop-variant'), 'primary');

  await layer(page, 'c9').click();
  await editor(page)
    .getByRole('button', { name: ru('designEdit.down') })
    .click();

  await editor(page).getByTestId('design-edit-comment').fill('Сделать карточки крупнее');
  await editor(page)
    .getByRole('button', { name: ru('designEdit.addComment') })
    .click();
  await expect(save(page)).toHaveText(ru('designEdit.save', { n: 4 }));
  await expectAccessible(page, 'Правка, four changes');

  // The created revision's body, read as it passes (never `waitForResponse(...).json()` after render, #1221).
  let created: DesignRevisionDto | null = null;
  await page.route(`**${REVISIONS}`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const fetched = await fetchRoute(route);
    created = fetched.json() as DesignRevisionDto;
    await route.fulfill(forwarded(fetched));
  });
  await save(page).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(ru('designEdit.dialogMessage'));
  await dialog.getByRole('textbox').fill('Посмотрите на шапку');
  await dialog.getByRole('button', { name: ru('designEdit.send') }).click();
  await expect(state(page)).toHaveAttribute('data-state', 'sent');
  await expect(state(page)).toContainText(ru('designEdit.sent'));
  await page.unroute(`**${REVISIONS}`);
  await expect.poll(() => created?.state).toBe('open');
  if (created === null) throw new Error('the revision was not created');
  return created;
}

interface DesignerJob {
  readonly claim: ClaimResponse;
  readonly revision: DesignRevisionDto;
  /** The job's own credentials: its token and a fresh runner JWT. */
  readonly headers: () => Record<string, string>;
}

/** A design-revision job claimed and started by the runner: its token and the revision as the job reads it. */
async function claimRevision(api: APIRequestContext, runner: E2eRunner, id: string): Promise<DesignerJob> {
  const claim = (await asRunner(api, runner, '/jobs/claim', {})) as ClaimResponse;
  expect(claim.job.kind).toBe('design-revision');
  expect(claim.job.role).toBe('ui-designer');
  expect(claim.job.items).toEqual([ISSUE]);
  await asRunner(api, runner, `/jobs/${claim.job.id}/events`, {
    events: [{ level: 'info', kind: 'started', payload: { skill: 'design-revision' } }],
  });
  // A runner JWT is single use (its `jti`): one per call.
  const headers = () => ({ Authorization: `Bearer ${claim.jobToken}`, 'X-Runner-Jwt': runnerJwt(runner) });
  const read = await api.get(`${REVISIONS}/${id}`, { headers: headers() });
  expect(read.status(), await read.text()).toBe(200);
  return { claim, revision: (await read.json()) as DesignRevisionDto, headers };
}

async function answer(
  api: APIRequestContext,
  runner: E2eRunner,
  job: DesignerJob,
  id: string,
  outcome: unknown,
): Promise<void> {
  const answered = await api.post(`${REVISIONS}/${id}/outcome`, { data: outcome, headers: job.headers() });
  expect(answered.status(), await answered.text()).toBe(200);
  await asRunner(api, runner, `/jobs/${job.claim.job.id}/finish`, {
    result: 'finished',
    summary: 'answered',
  });
}

/** What GitHub's push webhook does: the project's reads start over, so the PR list shows the new head at once. */
async function bumpReadEpoch(testInfo: TestInfo): Promise<void> {
  await localD1(
    testInfo.workerIndex,
    `UPDATE projects SET cache_epoch = cache_epoch + 1 WHERE slug = '${SLUG}'`,
  );
}

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, [REPO]);
  await seedDesignPr(stack, BASE_SHA);
});

test.afterAll(async ({ stack }) => {
  if (stack.fakeURL !== null) {
    await clearFakePulls(stack, REPO);
  }
});

test('the owner edits a live frame and saves; the designer commits it, and the board shows the new head', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Правка edits on a Mac');
  test.setTimeout(120_000);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);

    await openEditor(page);
    await expect(editor(page).getByRole('heading', { level: 2 })).toContainText('Идёт прогон');
    const sent = await editAndSave(page);
    expect(sent.baseSha).toBe(BASE_SHA);
    expect(sent.round).toBe(ROUND);
    await expectAccessible(page, 'Правка, sent to the designer');

    // The designer's job: reads the revision, applies its ops to the round, pushes the document to the PR.
    const job = await claimRevision(api, runner, sent.id);
    expect(job.revision.ops.map((op) => op.op)).toEqual(['setText', 'setProp', 'move']);
    expect(job.revision.comments.map((comment) => comment.text)).toEqual(['Сделать карточки крупнее']);
    expect(job.revision.note).toBe('Посмотрите на шапку');
    const applied = applyDesignOps(baseDocument(), job.revision.ops);
    if (!applied.ok) throw new Error(`the revision does not apply: ${applied.detail}`);
    await fakePost(stack, '/_fake/commit', {
      repo: REPO,
      sha: APPLIED_SHA,
      files: { [DOC_PATH]: `${JSON.stringify(applied.doc, null, 2)}\n` },
    });
    await seedDesignPr(stack, APPLIED_SHA);
    await bumpReadEpoch(testInfo);
    await answer(api, runner, job, sent.id, { applied: { commit: APPLIED_SHA } });

    // The owner comes back to the board: the answer, and the frame drawn from the designer's commit.
    await page.reload();
    await openEditor(page);
    await expect(state(page)).toHaveAttribute('data-state', 'applied');
    await expect(state(page)).toHaveText(ru('designEdit.applied', { commit: APPLIED_SHA.slice(0, 7) }));
    await expect.poll(() => rendererText(page)).toContain('Команда · правка');
    await expect(save(page)).toBeDisabled();
    await expectAccessible(page, 'Правка, applied');
  } finally {
    await api.dispose();
  }
});

test('the designer asks a question instead; the owner sees «Есть вопрос» and the text', async ({
  page,
  stack,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Правка edits on a Mac');
  test.setTimeout(90_000);
  const api = await apiClient(stack);
  try {
    const runner = await enrolRunner(api, SLUG);
    expect(await claimStatus(api, runner)).toBe(204);
    await openEditor(page);
    const sent = await editAndSave(page);

    const job = await claimRevision(api, runner, sent.id);
    await answer(api, runner, job, sent.id, {
      question: { text: 'Кнопку «Остановить» сделать главной на всех экранах или только здесь?' },
    });

    await page.reload();
    await openEditor(page);
    await expect(state(page)).toHaveAttribute('data-state', 'question');
    await expect(state(page)).toContainText(ru('designEdit.question'));
    await expect(state(page).locator('.de__question')).toHaveText(
      'Кнопку «Остановить» сделать главной на всех экранах или только здесь?',
    );
    // The round did not move: the frame still draws the PR's first head.
    await expect.poll(() => rendererText(page)).toContain('Команда');
    await expectAccessible(page, 'Правка, the designer asks');
  } finally {
    await api.dispose();
  }
});

test('Правка is modal: Tab stays inside, the shell is inert, Escape gives focus back to the frame', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Правка edits on a Mac');
  // #1315: the shell under the full-screen layer stayed in the Tab order and the AT tree.
  await openEditor(page);
  await expect(editor(page)).toHaveAttribute('role', 'dialog');
  await expect(editor(page)).toHaveAttribute('aria-modal', 'true');
  await expect(editor(page).getByRole('heading', { level: 2 })).toBeFocused();
  const isShellInert = () =>
    page.evaluate(() => document.querySelector('nav.shell__sidebar')?.closest('[inert]') != null);
  expect(await isShellInert()).toBe(true);

  // Past the last control and round again: focus never leaves the editor.
  const isInEditor = () =>
    page.evaluate(() =>
      document.querySelector('[data-testid="design-editor"]')?.contains(document.activeElement),
    );
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press('Tab');
    expect(await isInEditor(), `Tab ${step + 1}`).toBe(true);
  }
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await isInEditor(), `Shift+Tab ${step + 1}`).toBe(true);
  }

  await editor(page).getByRole('heading', { level: 2 }).focus();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  expect(await isShellInert()).toBe(false);
  await expect(canvasShot(page, ISSUE, 'mac')).toBeFocused();
});

test('the iPhone looks, selects and comments; the renderer asks for nothing but its own page', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the phone layout');
  // The page's own requests stay on the app origin (the `outsideRequests` fixture); the frame loads its page only.
  const fromRenderer: string[] = [];
  page.on('request', (request) => {
    const frame = request.frame();
    if (frame !== page.mainFrame() && new URL(request.url()).pathname !== '/design-renderer/') {
      fromRenderer.push(request.url());
    }
  });

  await openEditor(page);
  await expect(editor(page)).toContainText(ru('designEdit.phoneOnly'));
  await layer(page, 't49').click();
  await expect(layer(page, 't49')).toHaveAttribute('aria-selected', 'true');
  // Look and select only: the inspector is read-only and no block can move.
  await expect(editor(page).locator('.de__form textarea')).toBeDisabled();
  await expect(editor(page).getByRole('button', { name: ru('designEdit.down') })).toHaveCount(0);

  await editor(page).getByTestId('design-edit-comment').fill('Крупнее заголовок');
  await editor(page)
    .getByRole('button', { name: ru('designEdit.addComment') })
    .click();
  await expect(save(page)).toHaveText(ru('designEdit.save', { n: 1 }));
  await expect(save(page)).toBeEnabled();
  await animationsSettled(page);
  await expectAccessible(page, 'Правка on the iPhone, a comment');
  expect(fromRenderer).toEqual([]);
});

test('a member sees the board and the frame read-only, and never reaches a write', async ({
  page,
  context,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one device is enough for the role');
  const member = await seedSessionMember(testInfo.workerIndex, 'design-member');
  await signIn(context, member);
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.includes('/designs/')) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  await openEditor(page);
  await expect(editor(page)).toContainText(ru('designEdit.memberOnly'));
  await layer(page, 't1').click();
  await expect(layer(page, 't1')).toHaveAttribute('aria-selected', 'true');
  await expect(editor(page).locator('.de__form textarea')).toBeDisabled();
  await expect(editor(page).getByTestId('design-edit-comment')).toHaveCount(0);
  await expect(save(page)).toHaveCount(0);
  await expect.poll(() => rendererText(page)).toContain('Команда');
  await animationsSettled(page);
  await expectAccessible(page, 'Правка for a member');
  expect(writes).toEqual([]);
});
