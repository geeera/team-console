import type { IssueRecord } from './github-records';
import { buildInbox, buildQuestions } from './inbox';
import { withOwnerQuestionsRevisions } from './owner-questions';
import { buildTrackerInbox, type TrackerInboxRow } from './tracker-inbox';

// #1323: the revision the owner's answer binds to, set on every item that carries owner questions.

const BODY =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `revisions["two questions, en"]` of @shared/owner-grammar's fixtures/owner-decisions.json: the same card. */
const STORAGE_REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';

function issue(number: number, labels: string[], body = BODY): IssueRecord {
  return {
    number,
    title: 'Pick the storage',
    body,
    htmlUrl: `https://github.com/geeera/edge-cases/issues/${String(number)}`,
    state: 'open',
    labels,
    isPullRequest: false,
    updatedAt: null,
    authorAssociation: 'OWNER',
    authorLogin: 'geeera',
    authorType: 'User',
  };
}

describe('withOwnerQuestionsRevisions', () => {
  it('sets the revision of the card the owner sees, the same hex the grammar fixture pins', async () => {
    const { items } = buildInbox({
      openIssues: [issue(1, ['needs:owner', 'owner:scope']), issue(2, ['needs:owner'], 'Pay the invoice.')],
      reviewerLogins: ['r'],
      repoFullName: 'a/b',
    });
    const [question, action] = await withOwnerQuestionsRevisions(items);
    expect(question).toMatchObject({
      number: 1,
      section: 'question',
      ownerQuestionsRevision: STORAGE_REVISION,
    });
    expect(action?.section).toBe('owner');
    expect(action).not.toHaveProperty('ownerQuestionsRevision');
  });

  it('keeps the question cards whole and in order', async () => {
    const { items } = buildQuestions([issue(3, ['kind:question', 'owner:money']), issue(1, ['needs:owner'])]);
    const revised = await withOwnerQuestionsRevisions(items);
    expect(revised.map((item) => [item.number, item.body.length > 0, item.allowedCommands])).toEqual(
      items.map((item) => [item.number, true, item.allowedCommands]),
    );
    expect(revised.every((item) => item.ownerQuestionsRevision === STORAGE_REVISION)).toBe(true);
  });

  it('gives a console-tracker row with the same questions the same revision', async () => {
    const row: TrackerInboxRow = {
      key: 'TC-7',
      number: 7,
      kind: 'chore',
      title: 'Pick the storage',
      body: BODY,
      labels: ['status:proposed', 'kind:chore', 'needs:owner', 'owner:legal'],
      createdByKind: 'job',
      ask: null,
    };
    const [item] = await withOwnerQuestionsRevisions(buildTrackerInbox([row]).items);
    expect(item).toMatchObject({ ownerQuestionsRevision: STORAGE_REVISION, categories: ['legal'] });
  });
});

describe('categories (#1323)', () => {
  it('lists every owner category of the item while category stays the strictest', () => {
    const { items } = buildInbox({
      openIssues: [issue(1, ['kind:question', 'owner:scope', 'owner:money'])],
      reviewerLogins: ['r'],
      repoFullName: 'a/b',
    });
    expect(items[0]).toMatchObject({ category: 'money', categories: ['money', 'scope'] });
  });
});
