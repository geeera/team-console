import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, isChatSendDto, type ChatSendDto } from '@shared/contracts';
import { ChatActionsRepo, ChatMessagesRepo } from '@worker/db';
import { newUlid } from '@worker/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { CHAT_RUN_START_ENABLED, isChatRunStartEnabled } from '../chat/chat-run-switch';
import { actionBody, seedChatTurn, sendAction, type ChatTurn } from '../testing/chat-action-kit';
import { orchestrationOf, runnerOf } from '../testing/orchestration-kit';
import { cancelJobsInFlight, sendAsRunner } from '../testing/runner-kit';
import { newKey, seedTrackerProject, send, type SeededProject } from '../testing/tracker-kit';

// #1553 slice 3: starting a run from the chat ships switched off (`CHAT_RUN_START_ENABLED`). The Worker refuses it on
// every path with `start-off`, which the PM relays and the thread words; pause, resume and stop are unaffected.

const P = '/api/v1/projects';

beforeEach(async () => {
  await cancelJobsInFlight();
});

async function readyProject(): Promise<SeededProject> {
  const project = await seedTrackerProject();
  const runner = await runnerOf(project.slug);
  expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);
  return project;
}

const say = (project: SeededProject, body: string, confirms?: string) =>
  send('POST', `${P}/${project.slug}/chat`, {
    body,
    clientKey: newKey().slice(0, 60),
    ...(confirms === undefined ? {} : { confirms }),
  });

async function jobsOf(slug: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate'`,
  )
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** A start card stored as it would have been while the switch was on, so the tap and the confirming send meet it. */
async function storedStartCard(project: SeededProject, turn: ChatTurn): Promise<string> {
  const id = newUlid();
  const replyId = newUlid();
  const at = new Date().toISOString();
  await env.DB.batch([
    new ChatMessagesRepo(env.DB).receiptStatement({
      id: replyId,
      accountId: OWNER_ACCOUNT_ID,
      projectSlug: project.slug,
      jobId: turn.jobId,
      body: 'Запустить команду?',
      at,
    }),
    ...new ChatActionsRepo(env.DB).insertStatements(
      {
        id,
        accountId: OWNER_ACCOUNT_ID,
        projectSlug: project.slug,
        jobId: turn.jobId,
        messageId: replyId,
        authorisedByMessageId: turn.messageId,
        kind: 'run.start',
        target: {},
        binding: { run: null },
        change: {},
        text: null,
        matchedWord: null,
        state: 'proposed',
        resultItemNumber: null,
        clientKey: `${turn.jobId}:${id}`,
        fromFiles: false,
        at,
      },
      [],
    ),
  ]);
  return id;
}

describe('the chat’s start as it ships', () => {
  it('is switched off by the constant', () => {
    expect(CHAT_RUN_START_ENABLED).toBe(false);
    expect(isChatRunStartEnabled()).toBe(false);
  });

  it('refuses «запускай» with `start-off`, starting nothing, with a runner ready', async () => {
    const project = await readyProject();
    const response = await say(project, 'запускай');
    expect(response.status).toBe(201);
    const body = (await response.json()) as ChatSendDto;
    expect(isChatSendDto(body)).toBe(true);
    expect(body.commandRefused).toEqual({ kind: 'run.start', reason: 'start-off' });
    expect(body.action).toBeUndefined();
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
    expect(await jobsOf(project.slug)).toBe(0);
  });

  it('refuses the PM’s start card with 409 `chat-command-refused` `start-off`, storing nothing', async () => {
    const project = await readyProject();
    const turn = await seedChatTurn(project, 'запусти команду');
    const response = await sendAction(
      project,
      turn,
      actionBody(turn, { kind: 'run.start', target: {}, binding: { run: null } }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'start-off' });
    expect(await new ChatActionsRepo(env.DB).carriedBy(project.slug, [turn.messageId])).toEqual([]);
  });

  it('refuses a direct tap and a confirming send on a start card, keeping it open', async () => {
    const project = await readyProject();
    const turn = await seedChatTurn(project, 'запусти команду');
    const id = await storedStartCard(project, turn);
    const tap = await send('POST', `${P}/${project.slug}/chat/actions/${id}/confirm`, {});
    expect(tap.status).toBe(409);
    expect(await tap.json()).toMatchObject({ reason: 'start-off' });
    const confirm = await say(project, 'да', id);
    expect(confirm.status).toBe(409);
    expect(await confirm.json()).toMatchObject({ reason: 'start-off' });
    expect(await new ChatActionsRepo(env.DB).find(project.slug, id)).toMatchObject({ state: 'proposed' });
    expect(await jobsOf(project.slug)).toBe(0);
  });

  it('answers `start-off` before a stopped account (#1559)', async () => {
    const project = await readyProject();
    await stopAccount(OWNER_ACCOUNT_ID)();
    try {
      const body = (await (await say(project, 'запускай')).json()) as ChatSendDto;
      expect(body.commandRefused?.reason).toBe('start-off');
    } finally {
      await resumeAccounts();
    }
  });

  it('leaves pause, resume and stop working', async () => {
    const project = await seedTrackerProject();
    expect(((await (await say(project, 'пауза')).json()) as ChatSendDto).action?.state).toBe('executed');
    expect(((await (await say(project, 'продолжай')).json()) as ChatSendDto).action?.state).toBe('executed');
    expect(((await (await say(project, 'стоп')).json()) as ChatSendDto).commandRefused?.reason).toBe(
      'run-idle',
    );
  });
});

// #1553: when the runner held `chat act` back because the project's plugin is too old, the status says so (by enum).
describe('the plugin update hint in the chat status', () => {
  async function statusAfterNotice(payload: Record<string, unknown>): Promise<boolean | undefined> {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Что нового?');
    const events = await sendAsRunner(turn.runner, 'POST', `/api/v1/runner/jobs/${turn.jobId}/events`, {
      events: [{ level: 'warn', kind: 'notice', payload }],
    });
    expect(events.status, await events.clone().text()).toBeLessThan(300);
    const status = await send('GET', `${P}/${project.slug}/chat/status`);
    return ((await status.json()) as { pluginUpdate?: boolean }).pluginUpdate;
  }

  it.each(['version-below', 'manifest-missing', 'version-not-semver'])('is on for %s', async (reason) => {
    expect(await statusAfterNotice({ chatAct: 'withheld', reason })).toBe(true);
  });

  it.each([
    [{ chatAct: 'withheld', reason: 'clone-differs' }],
    [{ chatAct: 'withheld', reason: 'not-regular-files' }],
    [{ chatAct: 'allowed' }],
    [{ passthrough: ['X'] }],
  ])('is off for %j', async (payload) => {
    expect(await statusAfterNotice(payload)).toBe(false);
  });
});
