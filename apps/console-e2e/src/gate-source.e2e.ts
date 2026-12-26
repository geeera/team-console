import { randomBytes } from 'node:crypto';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import { expect, expectAccessible, requireLocalStack, test } from './support/fixtures';
import { ru } from './support/i18n';
import { seedConsoleProjects } from './support/console-project';
import { startOnPaperDesk, turnOnPult } from './support/skin';
import type { Stack } from './support/stack';
import { seedSessionMember, signIn } from './support/session-owners';
import { localD1, sqlText } from './support/tracker-seed';

/**
 * The console gate in the console (#1106) on the local stack: the owner's gate-source switch in Settings › Team with
 * its readiness check and the D1 shadow window, held back with its reasons and switched both ways through the real
 * Worker; a member never sees it; a pull request's page shows the gate, the shadow compare and the verdict rows, the
 * reviewer's text as text. Every row is seeded in D1 as the API, the runner and the plugin would have written it.
 */

const SLUG = 'team-console';
const TEAM = `/settings/projects/${SLUG}/team`;
const PR = 7;
const HEAD = 'c'.repeat(40);
const DAY_MS = 86_400_000;

const iso = (daysAgo: number): string => new Date(Date.now() - daysAgo * DAY_MS).toISOString();
const base64url = (bytes: number): string => randomBytes(bytes).toString('base64url');

let ids = 0;
/** A ULID-shaped id the CHECKs accept; `tag` keeps the kinds apart for a reader of the database. */
function idOf(tag: 'RN' | 'JB' | 'VD'): string {
  ids += 1;
  return `01E2E1106${tag}${String(ids).padStart(15, '0')}`;
}

/** An enrolled runner serving every project, with a live role key for each role in `roles`; answers the key ids. */
async function seedRunner(
  workerIndex: number,
  name: string,
  roles: readonly ('qa' | 'reviewer' | 'security')[],
): Promise<{ readonly id: string; readonly keys: Readonly<Record<string, number>> }> {
  const id = idOf('RN');
  const jwk = (): string => JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: base64url(32) });
  const keyIds: Record<string, number> = {};
  const statements = [
    `INSERT INTO runners (id, account_id, name, public_key_jwk, isolation, version, enrolled_at, project_scope)
     VALUES (${[id, OWNER_ACCOUNT_ID, name, jwk(), 'user', '0.3.0', iso(30), 'all'].map(sqlText).join(', ')});`,
  ];
  roles.forEach((role, n) => {
    const keyId = 9000 + ids * 10 + n;
    keyIds[role] = keyId;
    statements.push(
      `INSERT INTO role_keys (id, runner_id, role, public_key_jwk, thumbprint, created_at)
       VALUES (${String(keyId)}, ${[id, role, jwk(), base64url(32), iso(20)].map(sqlText).join(', ')});`,
    );
  });
  await localD1(workerIndex, statements.join('\n'));
  return { id, keys: keyIds };
}

/** Pull request `number` as the mirror holds it: open on `HEAD` from the project's own repository, CI green. */
function pullRequestSql(number: number, state: 'open' | 'merged', title = 'Gate view'): string {
  const text = [SLUG, String(number)].map(sqlText).join(', ');
  const rest = [title, `feature/tc-${String(number)}`, HEAD, 'dev', state]
    .concat(`https://github.com/geeera/${SLUG}/pull/${String(number)}`)
    .map(sqlText)
    .join(', ');
  return `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
     ci_state, ci_stale, head_fork, updated_at, synced_at)
   VALUES (${text}, ${String(number)}, ${rest}, 'success', 0, 0, ${sqlText(iso(1))}, ${sqlText(iso(1))});`;
}

/** `gate-shadow` notices from finished `orchestrate` steps, as the plugin's `pr gate` posts them. */
function shadowNoticesSql(
  notices: readonly { pr: number; agree: boolean; at: string; keys?: string[] }[],
): string {
  return notices
    .map((notice) => {
      const job = idOf('JB');
      const payload = JSON.stringify({
        gate_shadow: notice.agree ? 'agree' : 'mismatch',
        keys: notice.keys ?? [],
        pr: notice.pr,
        head_sha: HEAD,
        passed: notice.agree,
      });
      return `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at)
         VALUES (${[
           job,
           OWNER_ACCOUNT_ID,
           SLUG,
           'orchestrate',
           'orchestrator',
           'owner',
           'finished',
           notice.at,
         ]
           .map(sqlText)
           .join(', ')});
       INSERT INTO job_events (job_id, seq, at, level, kind, payload)
         VALUES (${sqlText(job)}, 1, ${sqlText(notice.at)}, 'info', 'notice', ${sqlText(payload)});`;
    })
    .join('\n');
}

/** Ten merged pull requests the shadow compared alike, the first nine days ago: the D1 window is met. */
async function seedMetWindow(workerIndex: number): Promise<void> {
  const prs = Array.from({ length: 10 }, (_, n) => 100 + n);
  await localD1(
    workerIndex,
    [
      ...prs.map((pr) => pullRequestSql(pr, 'merged')),
      shadowNoticesSql(prs.map((pr, n) => ({ pr, agree: true, at: iso(9 - n * 0.5) }))),
    ].join('\n'),
  );
}

async function prepared(stack: Stack, workerIndex: number): Promise<void> {
  await seedConsoleProjects(stack, workerIndex);
}

test.beforeEach(({ stack }) => {
  requireLocalStack(stack);
});

test('the owner switches the gate to the console once ready, and back to GitHub', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await seedRunner(testInfo.workerIndex, 'mac-mini', ['qa', 'reviewer', 'security']);
  await seedMetWindow(testInfo.workerIndex);

  await page.goto(TEAM);
  const section = page.getByTestId('gate-switch');
  await expect(section.getByRole('heading', { level: 2, name: ru('gate.switch.title') })).toBeVisible();
  await expect(section.getByTestId('gate-switch-current')).toHaveText(ru('gate.switch.current.github'));
  await expect(section.getByTestId('gate-switch-readiness')).toHaveText(ru('gate.switch.readiness.ready'));
  await expect(section.getByTestId('gate-switch-runners')).toContainText('mac-mini');
  await expect(section.getByTestId('gate-switch-window')).toHaveText(ru('gate.switch.window.met'));
  await expectAccessible(page, 'Settings › Team, gate source ready');

  const toConsole = section.getByTestId('gate-switch-to-console');
  await expect(toConsole).not.toHaveAttribute('aria-disabled', 'true');
  await toConsole.click();
  const dialog = page.getByRole('alertdialog', { name: ru('gate.switch.confirm.consoleTitle') });
  await expect(dialog).toContainText(ru('gate.switch.confirm.consoleBody'));
  await dialog.getByRole('button', { name: ru('gate.switch.confirm.consoleAction') }).click();
  await expect(dialog).toBeHidden();
  await expect(section.getByTestId('gate-switch-current')).toHaveText(ru('gate.switch.current.console'));
  await expect(page.getByTestId('gate-switch-announcement')).toHaveText(ru('gate.switch.saved.console'));

  await section.getByTestId('gate-switch-to-github').click();
  const back = page.getByRole('alertdialog', { name: ru('gate.switch.confirm.githubTitle') });
  await back.getByRole('button', { name: ru('gate.switch.confirm.githubAction') }).click();
  await expect(section.getByTestId('gate-switch-current')).toHaveText(ru('gate.switch.current.github'));
});

test('the switch to the console is held back, with its reasons, until the runners and the window are ready', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await seedRunner(testInfo.workerIndex, 'linux-box', ['qa']);
  await localD1(
    testInfo.workerIndex,
    [
      pullRequestSql(100, 'merged'),
      shadowNoticesSql([{ pr: 100, agree: false, at: iso(2), keys: ['verdicts'] }]),
    ].join('\n'),
  );

  await page.goto(TEAM);
  const section = page.getByTestId('gate-switch');
  await expect(section.getByTestId('gate-switch-readiness')).toHaveText(ru('gate.switch.readiness.notReady'));
  await expect(section.getByTestId('gate-switch-runners')).toContainText('REVIEW, SECURITY');
  await expect(section.getByTestId('gate-switch-mismatch')).toContainText('PR #100');
  const toConsole = section.getByTestId('gate-switch-to-console');
  await expect(toConsole).toHaveAttribute('aria-disabled', 'true');
  await expect(section.getByTestId('gate-switch-blocked')).toContainText(ru('gate.switch.blocked.role-keys'));
  await expect(toConsole).toHaveAccessibleDescription(new RegExp(ru('gate.switch.blocked.role-keys')));
  await expectAccessible(page, 'Settings › Team, gate source held back');

  // `aria-disabled` keeps the button focusable with its reasons; a press still does nothing.
  await toConsole.click({ force: true });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(section.getByTestId('gate-switch-current')).toHaveText(ru('gate.switch.current.github'));
  // Nothing on this page scrolls sideways, the phone included.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the Worker holds the switch when a key was revoked after the page read it, with the hold copy', async ({
  page,
  stack,
}, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  const runner = await seedRunner(testInfo.workerIndex, 'mac-mini', ['qa', 'reviewer', 'security']);
  await seedMetWindow(testInfo.workerIndex);

  await page.goto(TEAM);
  const section = page.getByTestId('gate-switch');
  const toConsole = section.getByTestId('gate-switch-to-console');
  await expect(section.getByTestId('gate-switch-readiness')).toHaveText(ru('gate.switch.readiness.ready'));
  await expect(toConsole).not.toHaveAttribute('aria-disabled', 'true');

  // #1137: the page still shows it ready; the server judges again on the PUT.
  await localD1(
    testInfo.workerIndex,
    `UPDATE role_keys SET revoked_at = ${sqlText(iso(0))} WHERE runner_id = ${sqlText(runner.id)} AND role = 'security';`,
  );
  await toConsole.click();
  const dialog = page.getByRole('alertdialog', { name: ru('gate.switch.confirm.consoleTitle') });
  const held = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/projects/${SLUG}/gate-source`) && response.request().method() === 'PUT',
  );
  await dialog.getByRole('button', { name: ru('gate.switch.confirm.consoleAction') }).click();
  expect((await held).status()).toBe(409);
  await expect(dialog).toContainText(ru('gate.switch.blocked.role-keys'));
  await expectAccessible(page, 'Settings › Team, gate source held by the Worker');
  await dialog.getByRole('button', { name: ru('ui.confirm.cancel') }).click();
  await expect(section.getByTestId('gate-switch-current')).toHaveText(ru('gate.switch.current.github'));
  await expect(toConsole).toHaveAttribute('aria-disabled', 'true');
});

test('a member never sees the gate-source switch', async ({ page, stack, context }, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await seedRunner(testInfo.workerIndex, 'mac-mini', ['qa', 'reviewer', 'security']);
  const member = await seedSessionMember(testInfo.workerIndex, 'teammate');
  await signIn(context, member);

  const status = page.waitForResponse((response) => response.url().endsWith(`/projects/${SLUG}/gate-source`));
  await page.goto(TEAM);
  expect((await status).status()).toBe(403);
  await expect(page.getByTestId('team-title')).toBeVisible();
  await expect(page.getByTestId('gate-switch')).toHaveCount(0);
  await expect(page.getByText(ru('gate.switch.title'))).toHaveCount(0);
});

test('a pull request’s page shows the gate, the shadow compare and the verdicts as text', async ({
  page,
  stack,
}, testInfo) => {
  await startOnPaperDesk(page);
  await prepared(stack, testInfo.workerIndex);
  const runner = await seedRunner(testInfo.workerIndex, 'mac-mini', ['qa', 'reviewer', 'security']);
  const job = idOf('JB');
  const verdict = idOf('VD');
  const body = 'Checked the flow.\n<img src=x onerror="window.__pwned=1"> **not bold**';
  await localD1(
    testInfo.workerIndex,
    [
      pullRequestSql(PR, 'open', 'Gate <b>view</b>'),
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, created_at)
         VALUES (${[job, OWNER_ACCOUNT_ID, SLUG, 'review', 'qa', 'owner', 'finished', runner.id, iso(1)].map(sqlText).join(', ')});`,
      `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
         body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at,
         base_ref)
       VALUES (${sqlText(verdict)}, ${sqlText(OWNER_ACCOUNT_ID)}, ${sqlText(SLUG)},
         (SELECT id FROM pull_requests WHERE project_slug = ${sqlText(SLUG)} AND number = ${String(PR)}), ${String(PR)},
         ${sqlText(HEAD)}, 'qa', 'approved', ${sqlText(body)}, ${sqlText('b'.repeat(64))}, ${sqlText(job)},
         ${sqlText(runner.id)}, ${String(runner.keys['qa'])}, '{"v":1}', ${sqlText(base64url(64))},
         ${sqlText(base64url(16))}, 'team-console:dev', ${sqlText(iso(1))}, ${sqlText(iso(1))}, 'dev');`,
      shadowNoticesSql([{ pr: PR, agree: false, at: iso(0.5), keys: ['verdicts'] }]),
    ].join('\n'),
  );

  await page.goto(`/p/${SLUG}/prs/${String(PR)}`);
  await expect(page.getByTestId('pr-title')).toContainText('Gate <b>view</b>');
  await expect(page.getByTestId('pr-github')).toHaveAttribute(
    'href',
    `https://github.com/geeera/${SLUG}/pull/${String(PR)}`,
  );
  // #1556: the readiness card says it in words first; the gate's own card sits in the developer details.
  await expect(page.getByTestId('readiness-status')).toHaveText(ru('gate.readiness.not-ready.status'));
  await page.getByTestId('pr-dev-details').locator('summary').click();
  const gate = page.getByTestId('gate-card');
  await expect(gate.getByTestId('gate-source')).toHaveText(ru('gate.source.github'));
  await expect(gate.getByTestId('gate-shadow')).toContainText('verdicts');
  await expect(gate.getByTestId('gate-outcome')).toHaveText(ru('gate.outcome.blocked'));

  const verdicts = page.getByTestId('verdict-list');
  await expect(verdicts.getByTestId('verdict-value')).toHaveText(ru('gate.verdicts.approved'));
  await expect(verdicts.getByTestId('verdict-body')).toHaveText(body);
  await expect(verdicts.locator('img, b, strong')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(verdicts.getByTestId('verdict-missing')).toHaveCount(2);
  await expectAccessible(page, 'Pull request gate and verdicts');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // #1183: «Пульт» stamps the approval in ink and leads every role row with its glyph; Paper Desk keeps the chip.
  await expect(verdicts.getByTestId('verdict-seal')).toBeHidden();
  // The reload closes the developer details again: open them before axe looks at the verdicts in each scheme.
  await turnOnPult(page);
  await page.getByTestId('pr-dev-details').locator('summary').click();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    await expect(verdicts.getByTestId('verdict-seal')).toBeVisible();
    await expectAccessible(page, `Pull request gate and verdicts, «Пульт» ${colorScheme}`);
  }
  await expect(verdicts.getByTestId('verdict-seal')).toHaveText(ru('gate.verdicts.approved'));
  await expect(verdicts.getByTestId('verdict-value')).toBeHidden();
  await expect(gate.getByTestId('gate-requirements').locator('tc-team-glyph')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByTestId('pr-back').click();
  await expect(page).toHaveURL(new RegExp(`/p/${SLUG}/board`));
});

test('a pull request the console does not hold says so', async ({ page, stack }, testInfo) => {
  await prepared(stack, testInfo.workerIndex);
  await page.goto(`/p/${SLUG}/prs/404`);
  await expect(page.getByTestId('pr-not-found')).toContainText('404');
});
