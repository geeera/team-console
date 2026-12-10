import { env } from 'cloudflare:test';
import { AT, OWNER_ACTOR, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import { isAppendOnlyConflict, isRevisionTaken } from './constraint-error';
import { OwnerDecisionsRepo } from './owner-decisions.repo';

// #1323 (migration 0065): the recorded choices of an option-card approve, attacked with raw SQL as a buggy repo or a
// later writer would. The repo writes them only in the shape below; the schema refuses anything else anyway.

const GUARD = /owner_decisions choices must be a bounded question set/;
const REV = 'f'.repeat(64);
let keyCounter = 0;

function question(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    n: 1,
    text: 'Which storage?',
    options: [
      { letter: 'a', text: 'R2' },
      { letter: 'b', text: 'SeaweedFS' },
    ],
    recommended: 'a',
    chosen: 'b',
    ...overrides,
  };
}

interface ChoiceColumns {
  readonly revision?: string | null;
  readonly questions?: string | null;
  readonly category?: string | null;
  readonly command?: string;
}

async function insertChoices(columns: ChoiceColumns): Promise<unknown> {
  const { slug } = await seedTrackerProject();
  const itemId = await seedTrackerItem(slug, 1);
  keyCounter += 1;
  return env.DB.prepare(
    `INSERT INTO owner_decisions (project_slug, item_id, command, text, decided_at, via, idempotency_key, revision,
       questions, category)
     VALUES (?1, ?2, ?3, '', ?4, 'web', ?5, ?6, ?7, ?8)`,
  )
    .bind(
      slug,
      itemId,
      columns.command ?? 'approve',
      AT,
      `key-choices-${String(keyCounter)}`,
      columns.revision === undefined ? REV : columns.revision,
      columns.questions === undefined ? JSON.stringify([question()]) : columns.questions,
      columns.category ?? null,
    )
    .run();
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error: unknown) {
    return error;
  }
  return null;
}

const json = (questions: readonly Record<string, unknown>[]): string => JSON.stringify(questions);
const letters = (count: number): { letter: string; text: string }[] =>
  'abcdefghi'
    .slice(0, count)
    .split('')
    .map((letter) => ({ letter, text: 'x' }));

describe('owner_decisions choices (0065)', () => {
  it('accepts a bounded question set with its revision and category, and a plain decision without them', async () => {
    await expect(insertChoices({ category: 'money' })).resolves.toBeTruthy();
    await expect(insertChoices({ revision: null, questions: null })).resolves.toBeTruthy();
    // A reject on an option card binds the revision alone, so the revision is answered once whichever way.
    await expect(insertChoices({ command: 'reject', questions: null })).resolves.toBeTruthy();
    const eight = 'abcdefgh'.split('').map((letter) => ({ letter, text: 'x'.repeat(300) }));
    const twenty = Array.from({ length: 20 }, (_, index) =>
      question({ n: index + 1, text: 'q'.repeat(500), options: eight, chosen: 'h' }),
    );
    await expect(insertChoices({ questions: json(twenty) })).resolves.toBeTruthy();
  });

  it.each<[string, ChoiceColumns]>([
    ['questions without a revision', { revision: null }],
    ['an upper-case revision', { revision: 'F'.repeat(64) }],
    ['a short revision', { revision: 'f'.repeat(63) }],
    ['choices on a reject', { command: 'reject' }],
    ['questions that are not JSON', { questions: '[{' }],
    ['an object instead of a list', { questions: JSON.stringify(question()) }],
    ['no question', { questions: '[]' }],
    ['21 questions', { questions: json(Array.from({ length: 21 }, () => question())) }],
    ['a question without its number', { questions: json([question({ n: undefined })]) }],
    ['a number as text', { questions: json([question({ n: '1' })]) }],
    ['an empty question text', { questions: json([question({ text: '' })]) }],
    ['a question text of 501', { questions: json([question({ text: 'q'.repeat(501) })]) }],
    ['one option', { questions: json([question({ options: letters(1) })]) }],
    ['nine options', { questions: json([question({ options: letters(9) })]) }],
    ['a choice past h', { questions: json([question({ chosen: 'i' })]) }],
    ['no recommendation', { questions: json([question({ recommended: undefined })]) }],
    ['no choice', { questions: json([question({ chosen: undefined })]) }],
    [
      'an option without a letter',
      { questions: json([question({ options: [{ text: 'R2' }, { letter: 'b', text: 'S' }] })]) },
    ],
    [
      'an option text of 301',
      {
        questions: json([
          question({
            options: [
              { letter: 'a', text: 'x'.repeat(301) },
              { letter: 'b', text: 'S' },
            ],
          }),
        ]),
      },
    ],
    ['an unknown category', { category: 'pricing' }],
  ])('refuses %s', async (_name, columns) => {
    const failure = await failureOf(async () => insertChoices(columns));
    expect(String(failure)).toMatch(GUARD);
    expect(isAppendOnlyConflict(failure)).toBe(false);
  });

  it('binds a revision to one decision per item: a second, racing one is refused as a taken revision', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const insert = async (key: string, command: string, revision: string, questions: string | null) =>
      env.DB.prepare(
        `INSERT INTO owner_decisions (project_slug, item_id, command, text, decided_at, via, idempotency_key, revision,
           questions)
         VALUES (?1, ?2, ?3, '', ?4, 'web', ?5, ?6, ?7)`,
      )
        .bind(slug, itemId, command, AT, key, revision, questions)
        .run();
    await insert('key-race-1', 'reject', REV, null);
    const failure = await failureOf(async () => insert('key-race-2', 'approve', REV, json([question()])));
    expect(isRevisionTaken(failure)).toBe(true);
    expect(isAppendOnlyConflict(failure)).toBe(false);
    await expect(insert('key-race-3', 'approve', 'e'.repeat(64), json([question()]))).resolves.toBeTruthy();
    const other = await seedTrackerItem(slug, 2);
    await expect(
      env.DB.prepare(
        `INSERT INTO owner_decisions (project_slug, item_id, command, text, decided_at, via, idempotency_key, revision)
         VALUES (?1, ?2, 'reject', '', ?3, 'web', 'key-race-4', ?4)`,
      )
        .bind(slug, other, AT, REV)
        .run(),
    ).resolves.toBeTruthy();
  });

  it('keeps the recorded choices append-only like every other column', async () => {
    await insertChoices({ revision: 'e'.repeat(64) });
    const failure = await failureOf(async () =>
      env.DB.prepare('UPDATE owner_decisions SET questions = NULL, revision = NULL WHERE revision = ?1')
        .bind('e'.repeat(64))
        .run(),
    );
    expect(String(failure)).toMatch(/append-only/);
  });
});

describe('OwnerDecisionsRepo with choices (#1323)', () => {
  it('writes the record the route builds and reads it back, findable by its revision', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const repo = new OwnerDecisionsRepo(env.DB);
    const questions = [
      {
        number: 1,
        text: 'Which storage?',
        options: [
          { letter: 'a', text: 'R2' },
          { letter: 'b', text: 'SeaweedFS' },
        ],
        recommended: 'a',
        chosen: 'b',
      },
    ];
    await env.DB.batch(
      repo.createStatements(
        slug,
        itemId,
        {
          command: 'approve',
          text: '',
          askId: null,
          reversesCommentId: null,
          via: 'push',
          idempotencyKey: 'key-choices-repo',
          choices: { questions, revision: REV, category: 'money' },
        },
        OWNER_ACTOR,
        AT,
      ),
    );
    const recorded = await repo.findByKey(itemId, 'key-choices-repo');
    expect(recorded).toMatchObject({ questions, revision: REV, category: 'money', via: 'push' });
    expect(await repo.findByRevision(itemId, REV)).toEqual(recorded);
    expect(await repo.findByRevision(itemId, 'd'.repeat(64))).toBeNull();
    const stored = await env.DB.prepare('SELECT questions FROM owner_decisions WHERE id = ?1')
      .bind(recorded?.id ?? 0)
      .first<{ questions: string }>();
    expect(JSON.parse(stored?.questions ?? 'null')).toEqual([
      { n: 1, text: 'Which storage?', options: questions[0]?.options, recommended: 'a', chosen: 'b' },
    ]);
  });
});
