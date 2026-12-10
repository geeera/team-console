import { expect, requireLocalStack, test } from './support/fixtures';
import { apiClient, fakeComments, fakePost, seed } from './support/stack';

/**
 * One-tap owner decisions, the API part (#1323 slice 2a): on the built Worker and the fake GitHub, an answer to a team
 * question's option card is bound to the revision of the questions the owner saw. It is written once as a single
 * comment that records the whole decision; the same answer again replays, a different one is refused as already
 * answered, and a stale revision is refused with the live one. The screens come in slice 2b.
 */
test.describe.configure({ mode: 'serial' });

const REPO = 'geeera/team-console';
const ISSUE = 13_231;
const ANSWER = `/api/v1/projects/team-console/issues/${String(ISSUE)}/answer`;
const BODY =
  'Groomed by the PM.\n\n**Your answer:** `/approve` · `/reject why`\n<!-- pt-ask -->\n\n' +
  '## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `revisions["two questions, en"]` of @shared/owner-grammar's fixtures/owner-decisions.json. */
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
const WORDS = 'Давайте сначала без approver';

function decision(letter: 'a' | 'b'): Record<string, unknown> {
  return {
    command: 'approve',
    text: WORDS,
    via: 'web',
    decision: {
      revision: REVISION,
      choices: [
        { number: 1, letter: 'a' },
        { number: 2, letter },
      ],
      confirmed: false,
    },
  };
}

test.beforeAll(async ({ stack }) => {
  requireLocalStack(stack);
  await seed(stack, [REPO]);
  await fakePost(stack, '/_fake/issue', {
    repo: REPO,
    number: ISSUE,
    title: 'Pick the storage',
    author: 'geeera',
    labels: ['needs:owner', 'owner:scope'],
    body: BODY,
  });
});

test('a stale revision is refused with the live one; nothing is written', async ({ stack }) => {
  const api = await apiClient(stack);
  try {
    const stale = {
      ...decision('b'),
      decision: { revision: '0'.repeat(64), choices: [{ number: 1, letter: 'a' }], confirmed: false },
    };
    const response = await api.post(ANSWER, { data: stale });
    expect(response.status(), await response.text()).toBe(409);
    expect(await response.json()).toMatchObject({
      type: 'https://team-console/problems/question-changed',
      revision: REVISION,
    });
    expect(await fakeComments(stack, ISSUE)).toEqual([]);
  } finally {
    await api.dispose();
  }
});

test('the answer is one comment recording every question; again replays, a different one is already answered', async ({
  stack,
}) => {
  const api = await apiClient(stack);
  try {
    const written = await api.post(ANSWER, { data: decision('b') });
    expect(written.status(), await written.text()).toBe(201);
    const day = new Date().toISOString().slice(0, 10);
    const comments = await fakeComments(stack, ISSUE);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.author).toBe('geeera');
    expect(comments[0]?.body).toBe(
      `/approve — owner (${day}, team console): «${WORDS}»\nQ2: b\n\n` +
        '- Q1. Which storage do we use? → (a)\n' +
        '  - (a) Cloudflare R2, free up to 10 GB — recommended\n' +
        '  - (b) Self-hosted SeaweedFS\n' +
        '- Q2. Who can answer from the phone? → (b)\n' +
        '  - (a) The owner only — recommended\n' +
        '  - (b) The owner and an approver\n\n' +
        `<!-- pt-owner-decision {"n":2,"rev":"${REVISION}","v":1} -->\n`,
    );
    // Evidence for the PR: the exact bytes the console wrote.
    console.log(`OWNER-DECISION-COMMENT ${JSON.stringify(comments[0]?.body)}`);

    const again = await api.post(ANSWER, { data: decision('b') });
    expect(again.status(), await again.text()).toBe(200);

    const other = await api.post(ANSWER, { data: decision('a') });
    expect(other.status(), await other.text()).toBe(409);
    expect(await other.json()).toMatchObject({ type: 'https://team-console/problems/already-answered' });
    expect(await fakeComments(stack, ISSUE)).toHaveLength(1);
  } finally {
    await api.dispose();
  }
});
