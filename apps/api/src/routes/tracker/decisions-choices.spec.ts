import type { DecisionDto, QuestionsDto } from '@shared/contracts';
import { OwnerDecisionsRepo } from '@worker/db';
import {
  PM,
  countRows,
  newKey,
  seedAsk,
  seedItem,
  seedTrackerProject,
  send,
  sendAsService,
  slugOf,
  type SeededProject,
} from '../../testing/tracker-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../../testing/session-kit';

// #1323 slice 2a: a decision on a console-tracker option card, bound to the revision of the questions the owner saw
// and recorded on the row (migration 0065). The owner identity only.

const QUESTIONS =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `revisions["two questions, en"]` of @shared/owner-grammar's fixtures/owner-decisions.json. */
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
const CHOICES = [
  { number: 1, letter: 'a' },
  { number: 2, letter: 'b' },
];

async function seededCard(
  labels: string[] = ['needs:owner', 'owner:scope'],
): Promise<{ project: SeededProject; path: string }> {
  const project = await seedTrackerProject();
  const { path } = await seedItem(project, { kind: 'chore', labels, body: QUESTIONS });
  return { project, path };
}

function approve(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: 'approve',
    via: 'web',
    decision: { revision: REVISION, choices: CHOICES, confirmed: false },
    ...overrides,
  };
}

async function decide(
  path: string,
  body: unknown,
  options: Parameters<typeof send>[3] = {},
): Promise<Response> {
  return send('POST', `${path}/decisions`, body, options);
}

async function problemBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.clone().json()) as Record<string, unknown>;
}

describe('POST …/items/:key/decisions on an option card (#1323)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the card with its revision and categories, then records every question on the row (201)', async () => {
    const { project, path } = await seededCard();
    const questions = (await (
      await send('GET', `/api/v1/projects/${project.slug}/questions`)
    ).json()) as QuestionsDto;
    expect(questions.items[0]).toMatchObject({ ownerQuestionsRevision: REVISION, categories: ['scope'] });

    const response = await decide(path, approve({ via: 'push' }));
    expect(response.status).toBe(201);
    const decision = (await response.json()) as DecisionDto;
    expect(decision).toMatchObject({
      command: 'approve',
      via: 'push',
      revision: REVISION,
      categories: ['scope'],
      questions: [
        {
          number: 1,
          text: 'Which storage do we use?',
          options: [
            { letter: 'a', text: 'Cloudflare R2, free up to 10 GB' },
            { letter: 'b', text: 'Self-hosted SeaweedFS' },
          ],
          recommended: 'a',
          chosen: 'a',
        },
        {
          number: 2,
          text: 'Who can answer from the phone?',
          options: [
            { letter: 'a', text: 'The owner only' },
            { letter: 'b', text: 'The owner and an approver' },
          ],
          recommended: 'a',
          chosen: 'b',
        },
      ],
    });
    const listed = (await (await send('GET', `${path}/decisions`)).json()) as { decisions: DecisionDto[] };
    expect(listed.decisions).toEqual([decision]);
  });

  it('replays the same key (one row); a new key for the same revision is 409 already-answered', async () => {
    const { project, path } = await seededCard();
    const key = newKey();
    const first = await decide(path, approve(), { key });
    const again = await decide(path, approve(), { key });
    expect(again.status).toBe(201);
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    const recorded = (await first.json()) as DecisionDto;
    expect(await again.json()).toEqual(recorded);

    const other = await decide(path, approve());
    expect(other.status).toBe(409);
    expect(await slugOf(other)).toBe('already-answered');
    expect(await problemBody(other)).toMatchObject({
      decisionId: recorded.id,
      decidedAt: recorded.decidedAt,
    });
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });

  it('409 question-changed when the body was edited since the read; nothing written', async () => {
    const { project, path } = await seededCard();
    const edited = await send(
      'PATCH',
      path,
      { body: QUESTIONS.replace('SeaweedFS', 'MinIO') },
      { ifMatch: '"1"' },
    );
    expect(edited.status).toBe(200);
    const response = await decide(path, approve());
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('question-changed');
    const live = (await problemBody(response))['revision'];
    expect(live).toMatch(/^[0-9a-f]{64}$/);
    expect(live).not.toBe(REVISION);
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });

  it('409 question-changed with revision null on an item without an option card', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question', labels: ['owner:scope'] });
    const response = await decide(path, approve());
    expect(response.status).toBe(409);
    expect(await problemBody(response)).toMatchObject({ revision: null });
  });

  it('422 answer-confirmation-required on an owner:money card (the open ask counts too); 201 when confirmed', async () => {
    const { project, path } = await seededCard(['needs:owner', 'owner:scope']);
    const ask = await seedAsk(path, { category: 'money', recommended: 'approve' });
    const refused = await decide(path, approve({ askId: ask.id }));
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('answer-confirmation-required');
    expect(await problemBody(refused)).toMatchObject({ categories: ['money'] });
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
    const confirmed = await decide(
      path,
      approve({ askId: ask.id, decision: { revision: REVISION, choices: CHOICES, confirmed: true } }),
    );
    expect(confirmed.status).toBe(201);
    expect(((await confirmed.json()) as DecisionDto).categories).toEqual(['money']);
  });

  it.each([
    [
      'a letter the question does not offer',
      [
        { number: 1, letter: 'a' },
        { number: 2, letter: 'c' },
      ],
    ],
    ['a question left out', [{ number: 1, letter: 'a' }]],
  ])('422 answer-choices-invalid on %s', async (_name, choices) => {
    const { project, path } = await seededCard();
    const response = await decide(
      path,
      approve({ decision: { revision: REVISION, choices, confirmed: false } }),
    );
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('answer-choices-invalid');
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });

  it.each([
    [approve({ command: 'reject', text: 'no' }), 'decision.choices'],
    [approve({ decision: { revision: 'x', confirmed: false } }), 'decision.revision'],
  ])('422 decision-invalid on %j naming %s', async (body, field) => {
    const { path } = await seededCard();
    const response = await decide(path, body);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('decision-invalid');
    expect(await problemBody(response)).toMatchObject({ field });
  });

  it('records the owner’s words verbatim in text next to the choices', async () => {
    const { path } = await seededCard();
    const response = await decide(path, approve({ text: 'Давайте сначала без approver' }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ text: 'Давайте сначала без approver', revision: REVISION });
  });

  it('records a reject bound to the revision without questions; the revision is then answered (409)', async () => {
    const { project, path } = await seededCard();
    const response = await decide(path, {
      command: 'reject',
      text: 'Не сейчас',
      via: 'web',
      decision: { revision: REVISION, confirmed: false },
    });
    expect(response.status).toBe(201);
    const rejected = (await response.json()) as DecisionDto;
    expect(rejected).toMatchObject({
      command: 'reject',
      questions: null,
      revision: REVISION,
      categories: ['scope'],
    });

    const approved = await decide(path, approve(), { key: newKey() });
    expect(approved.status).toBe(409);
    expect(await slugOf(approved)).toBe('already-answered');
    expect(await problemBody(approved)).toMatchObject({ decisionId: rejected.id });
    const again = await decide(
      path,
      { command: 'reject', text: 'Нет', via: 'web', decision: { revision: REVISION, confirmed: false } },
      { key: newKey() },
    );
    expect(again.status).toBe(409);
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });

  it('409 already-answered when a concurrent answer took the revision between the read and the write', async () => {
    const { project, path } = await seededCard();
    expect((await decide(path, approve(), { key: newKey() })).status).toBe(201);
    // The second request's read misses the first decision, as when both read before either wrote.
    const read = vi.spyOn(OwnerDecisionsRepo.prototype, 'findByRevision').mockResolvedValueOnce(null);
    const raced = await decide(
      path,
      approve({
        decision: {
          revision: REVISION,
          choices: [
            { number: 1, letter: 'b' },
            { number: 2, letter: 'a' },
          ],
          confirmed: false,
        },
      }),
      { key: newKey() },
    );
    expect(read).toHaveBeenCalled();
    expect(raced.status).toBe(409);
    expect(await slugOf(raced)).toBe('already-answered');
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });

  it('422 answer-confirmation-required for a plain approve on an owner:money option card; nothing written', async () => {
    const { project, path } = await seededCard(['needs:owner', 'owner:money']);
    const refused = await decide(path, { command: 'approve', via: 'web' });
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('answer-confirmation-required');
    expect(await problemBody(refused)).toMatchObject({ categories: ['money'] });
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });

  it('keeps a plain approve on a scope option card working: today’s screens send no decision', async () => {
    const { path } = await seededCard();
    const response = await decide(path, { command: 'approve', via: 'web' });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ command: 'approve', questions: null, revision: null });
  });

  it('403 owner-only for a job and the service identity with a decision body; nothing written', async () => {
    const { project, path } = await seededCard();
    const job = await decide(path, approve(), { job: PM });
    expect(job.status).toBe(403);
    expect(await slugOf(job)).toBe('owner-only');
    const service = await sendAsService('POST', `${path}/decisions`, approve());
    expect(service.status).toBe(403);
    expect(await slugOf(service)).toBe('owner-only');
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });

  it('403 for a member session of the project’s account; nothing written', async () => {
    const owner = await seedSessionUser('owner');
    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const project = await seedAccountProject(owner.account, { tracker: 'console' });
    const response = await sendAsSession(
      { cookie: await seedSession(memberId) },
      'POST',
      `/api/v1/projects/${project.slug}/items/${String(project.keyPrefix)}-1/decisions`,
      approve(),
    );
    expect(response.status).toBe(403);
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });
});
