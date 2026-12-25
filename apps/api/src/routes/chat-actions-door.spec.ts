import type { ItemListDto } from '@shared/contracts';
import { actionBody, actionOf, createBody, seedChatTurn } from '../testing/chat-action-kit';
import { cancelJobsInFlight, sendAsJob } from '../testing/runner-kit';
import { seedTrackerProject, slugOf } from '../testing/tracker-kit';

/**
 * `chat act` as the runner sends it (#1553 with #1616): through the job's own project door,
 * `/api/v1/runner/jobs/<job>/project/…`, with the job token and the runner's JWT, never the local stand-in. The
 * action is judged as on the direct path: run at once when the cited owner message orders it, kept as a card
 * otherwise, the same client key answered once whichever path repeats it, and the owner's confirm never the job's.
 */

const door = (jobId: string, rest: string): string => `/api/v1/runner/jobs/${jobId}/project/${rest}`;

describe('chat actions through the job project door (#1553, #1616)', () => {
  beforeEach(async () => {
    await cancelJobsInFlight();
  });

  it('runs an ordered create once, a repeat over the direct path included', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Заведи задачу: экспорт в CSV');
    const body = createBody(turn);

    const first = await sendAsJob(turn.runner, turn.jobToken, 'POST', door(turn.jobId, 'chat/actions'), body);
    expect(first.status).toBe(201);
    const action = await actionOf(first);
    expect(action.state).toBe('executed');

    const again = await sendAsJob(
      turn.runner,
      turn.jobToken,
      'POST',
      `/api/v1/projects/${project.slug}/chat/actions`,
      body,
    );
    expect(again.ok).toBe(true);
    expect((await actionOf(again)).id).toBe(action.id);

    const items = await sendAsJob(turn.runner, turn.jobToken, 'GET', door(turn.jobId, 'items'));
    expect(((await items.json()) as ItemListDto).items).toHaveLength(1);
  });

  it('keeps a create nobody ordered as a card', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Что по прогрессу?');
    const response = await sendAsJob(
      turn.runner,
      turn.jobToken,
      'POST',
      door(turn.jobId, 'chat/actions'),
      createBody(turn),
    );
    expect((await actionOf(response)).state).toBe('proposed');
  });

  it('refuses a message of another project, and the job’s confirm of its own card', async () => {
    const project = await seedTrackerProject();
    const other = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Заведи задачу: экспорт в CSV');
    const foreign = await seedChatTurn(other, 'Заведи задачу: чужая');

    const cited = await sendAsJob(turn.runner, turn.jobToken, 'POST', door(turn.jobId, 'chat/actions'), {
      ...createBody(turn),
      authorisedBy: foreign.messageId,
    });
    expect(cited.ok).toBe(false);

    const card = await actionOf(
      await sendAsJob(
        turn.runner,
        turn.jobToken,
        'POST',
        door(turn.jobId, 'chat/actions'),
        actionBody(turn, {
          kind: 'item.create',
          target: {},
          binding: {},
          text: { title: 'x', body: 'y' },
          change: { kind: 'feature' },
        }),
      ),
    );
    const confirm = await sendAsJob(
      turn.runner,
      turn.jobToken,
      'POST',
      door(turn.jobId, `chat/actions/${card.id}/confirm`),
      {},
    );
    expect(confirm.status).toBe(403);
    expect(await slugOf(confirm)).not.toBeNull();
  });
});
