import type { ChatActionDto, ChatSendDto } from '@shared/contracts';
import { seedClaimedJob, type TestRunner } from './runner-kit';
import { newKey, send, type SeededProject } from './tracker-kit';

/**
 * Test-only kit for the chat actions (#1553): a live `chat` job claimed by a runner of the project, an owner message
 * it can cite, and the job's requests through the local stand-in with `kind: 'chat'`.
 */

export interface ChatTurn {
  readonly jobId: string;
  readonly runner: TestRunner;
  readonly jobToken: string;
  /** The owner message the actions cite. */
  readonly messageId: string;
}

/** An owner message of the project, as the console sends it. */
export async function sendOwnerMessage(
  project: SeededProject,
  body: string,
  confirms?: string,
  attachments: readonly string[] = [],
): Promise<Response> {
  return send('POST', `/api/v1/projects/${project.slug}/chat`, {
    body,
    clientKey: newKey().slice(0, 60),
    ...(confirms === undefined ? {} : { confirms }),
    ...(attachments.length === 0 ? {} : { attachments }),
  });
}

export async function ownerMessageId(
  project: SeededProject,
  body: string,
  attachments: readonly string[] = [],
): Promise<string> {
  const response = await sendOwnerMessage(project, body, undefined, attachments);
  if (response.status !== 201) {
    throw new Error(`sending a chat message answered ${String(response.status)}: ${await response.text()}`);
  }
  return ((await response.json()) as ChatSendDto).message.id;
}

/** The live `chat` job first (so the owner's send finds it live and queues no other), then the owner's message. */
export async function seedChatTurn(project: SeededProject, body: string): Promise<ChatTurn> {
  const claimed = await seedClaimedJob(project.slug, 'chat');
  return { ...claimed, messageId: await ownerMessageId(project, body) };
}

let actionCounter = 0;

/** A request body of `POST …/chat/actions`, a fresh client key each time. */
export function actionBody(turn: ChatTurn, members: Record<string, unknown>): Record<string, unknown> {
  actionCounter += 1;
  return {
    authorisedBy: turn.messageId,
    clientKey: `${turn.jobId}:a${String(actionCounter)}`,
    reply: 'Сделано.',
    ...members,
  };
}

export const createBody = (turn: ChatTurn, title = 'Export to CSV'): Record<string, unknown> =>
  actionBody(turn, {
    kind: 'item.create',
    target: {},
    binding: {},
    text: { title, body: 'As a user I export the board.' },
    change: { kind: 'feature' },
  });

export const noteBody = (turn: ChatTurn, item: number, version: number): Record<string, unknown> =>
  actionBody(turn, {
    kind: 'comment.note',
    target: { item },
    binding: { version },
    text: { body: 'The owner wants CSV first.' },
  });

/** The `chat` job's request through the stand-in (kind `chat`, its own job id). */
export async function sendAction(
  project: SeededProject,
  turn: ChatTurn,
  body: unknown,
  role = 'pm',
): Promise<Response> {
  return send('POST', `/api/v1/projects/${project.slug}/chat/actions`, body, {
    key: null,
    job: { role, kind: 'chat', jobId: turn.jobId },
  });
}

export async function actionOf(response: Response): Promise<ChatActionDto> {
  return (await response.clone().json()) as ChatActionDto;
}

/** What a decision proposal binds, as the PM reads it: the item's version, its open question and its option card. */
export interface DecisionSeed {
  readonly item: number;
  readonly version: number;
  readonly askId?: number | null;
  readonly revision?: string | null;
  readonly choices?: readonly { readonly number: number; readonly letter: string }[];
}

/** A decision proposal (#1553 slice 4). */
export const decisionBody = (
  turn: ChatTurn,
  kind: string,
  seed: DecisionSeed,
  members: Record<string, unknown> = {},
): Record<string, unknown> =>
  actionBody(turn, {
    kind,
    target: { item: seed.item },
    binding: { version: seed.version, askId: seed.askId ?? null, revision: seed.revision ?? null },
    ...(seed.choices === undefined ? {} : { change: { choices: seed.choices } }),
    reply: 'Подтвердите решение на карточке.',
    ...members,
  });
