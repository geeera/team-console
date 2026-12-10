import type { APIRequestContext } from '@playwright/test';
import { expect, requireLocalStack, test } from './support/fixtures';
import { apiClient, seed } from './support/stack';
import { createItem, switchToConsoleTracker } from './support/tracker-seed';

/**
 * One-tap owner decisions, the API part (#1323 slice 2a), on the built Worker: a console-tracker item whose body asks
 * two owner questions is read with the revision of its questions; the owner's answer bound to that revision is
 * recorded once with every question and the chosen options; the same request replays, another answer to that
 * revision is already answered, and a stale revision is refused with the live one. The screens come in slice 2b.
 */
test.describe.configure({ mode: 'serial' });

const SLUG = 'team-console';
const BODY =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `revisions["two questions, en"]` of @shared/owner-grammar's fixtures/owner-decisions.json. */
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
let number = 0;

function decision(letter: 'a' | 'b', revision = REVISION): Record<string, unknown> {
  return {
    command: 'approve',
    via: 'web',
    decision: {
      revision,
      choices: [
        { number: 1, letter: 'a' },
        { number: 2, letter },
      ],
      confirmed: false,
    },
  };
}

async function decide(
  api: APIRequestContext,
  body: unknown,
  key: string,
): Promise<{ status: number; body: unknown }> {
  const response = await api.post(`/api/v1/projects/${SLUG}/items/TC-${String(number)}/decisions`, {
    data: body,
    headers: { 'Idempotency-Key': key },
  });
  const text = await response.text();
  // Evidence for the PR: the status and the body the Worker answered.
  console.log(`OWNER-DECISION ${String(response.status())} ${text}`);
  return { status: response.status(), body: JSON.parse(text) as unknown };
}

test.beforeAll(async ({ stack }, testInfo) => {
  requireLocalStack(stack);
  await seed(stack, ['geeera/team-console']);
  await switchToConsoleTracker(testInfo.workerIndex, SLUG, 'TC');
  const api = await apiClient(stack);
  try {
    for (const name of ['needs:owner', 'owner:scope']) {
      const label = await api.post(`/api/v1/projects/${SLUG}/labels`, {
        data: { name, color: 'b60205' },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      expect([201, 409], await label.text()).toContain(label.status());
    }
    number = await createItem(api, SLUG, {
      title: 'Pick the storage',
      kind: 'chore',
      body: BODY,
      labels: ['needs:owner', 'owner:scope'],
    });
  } finally {
    await api.dispose();
  }
});

test('the questions are read with their revision and category', async ({ stack }) => {
  const api = await apiClient(stack);
  try {
    const response = await api.get(`/api/v1/projects/${SLUG}/questions`);
    expect(response.status()).toBe(200);
    const { items } = (await response.json()) as { items: Record<string, unknown>[] };
    expect(items.find((item) => item['number'] === number)).toMatchObject({
      ownerQuestionsRevision: REVISION,
      categories: ['scope'],
    });
  } finally {
    await api.dispose();
  }
});

test('a stale revision is refused with the live one; nothing is recorded', async ({ stack }) => {
  const api = await apiClient(stack);
  try {
    const stale = await decide(api, decision('b', '0'.repeat(64)), crypto.randomUUID());
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      type: 'https://team-console/problems/question-changed',
      revision: REVISION,
    });
    const listed = await api.get(`/api/v1/projects/${SLUG}/items/TC-${String(number)}/decisions`);
    expect(((await listed.json()) as { decisions: unknown[] }).decisions).toEqual([]);
  } finally {
    await api.dispose();
  }
});

test('the answer records every question and the chosen options once; another answer is already answered', async ({
  stack,
}) => {
  const api = await apiClient(stack);
  try {
    const key = crypto.randomUUID();
    const written = await decide(api, decision('b'), key);
    expect(written.status).toBe(201);
    expect(written.body).toMatchObject({
      command: 'approve',
      revision: REVISION,
      categories: ['scope'],
      questions: [
        { number: 1, recommended: 'a', chosen: 'a' },
        { number: 2, recommended: 'a', chosen: 'b' },
      ],
    });

    const again = await decide(api, decision('b'), key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(written.body);

    const other = await decide(api, decision('a'), crypto.randomUUID());
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({
      type: 'https://team-console/problems/already-answered',
      decisionId: (written.body as { id: number }).id,
    });
    const listed = await api.get(`/api/v1/projects/${SLUG}/items/TC-${String(number)}/decisions`);
    expect(((await listed.json()) as { decisions: unknown[] }).decisions).toHaveLength(1);
  } finally {
    await api.dispose();
  }
});
