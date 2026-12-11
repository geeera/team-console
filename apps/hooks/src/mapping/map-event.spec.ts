import { questionNotification } from '@worker/push';
import { envelopeOf, type JsonObject } from '../github/payload';
import {
  issueCommentEvent,
  issuesEvent,
  pullRequestEvent,
  pushEvent,
  workflowRunEvent,
} from '../testing/payloads';
import {
  DEMO_LABEL,
  PM_REPLY_MARKER,
  deepLinkOf,
  mapEvent,
  settingsLinkOf,
  type MappedProject,
} from './map-event';
import { applySnooze } from './snooze';

const project: MappedProject = { slug: 'storify', displayName: 'Storify', language: 'ru' };

/** The partial shape of a mapped push: its deep link and some notification fields. */
function pushed(url: string, fields: Record<string, unknown> = {}) {
  return {
    kind: 'push',
    notification: {
      notification: { ...fields, data: { onActionClick: { default: { url } } } },
    },
  };
}

function map(event: string, payload: JsonObject, target: MappedProject = project) {
  return mapEvent(target, event, envelopeOf(payload), payload);
}

describe('mapEvent — one test per row of the architect note', () => {
  it('row 1: issues.opened that needs the owner → decision push to the question', () => {
    const result = map('issues', issuesEvent('opened', { number: 42, labels: ['kind:question'] }));
    expect(result).toEqual({
      kind: 'push',
      notification: questionNotification({
        language: 'ru',
        slug: 'storify',
        projectName: 'Storify',
        number: 42,
        issueTitle: 'Pick the onboarding copy',
        kind: 'decision',
        recommendedAction: false,
      }),
      urgent: false,
    });
    expect(result).toMatchObject(
      pushed('/p/storify/questions#42', { title: 'Storify · нужно ваше решение' }),
    );
  });

  it('row 1: issues.labeled when the added label is the one that made it need the owner', () => {
    const labeled = issuesEvent('labeled', { number: 9, labels: ['needs:owner'], addedLabel: 'needs:owner' });
    expect(map('issues', labeled)).toMatchObject({
      ...pushed('/p/storify/questions#9'),
    });

    const alreadyWaiting = issuesEvent('labeled', {
      labels: ['needs:owner', 'priority:high'],
      addedLabel: 'priority:high',
    });
    expect(map('issues', alreadyWaiting)).toEqual({ kind: 'ignored', reason: 'no-notification' });
  });

  it('row 1: an issue that does not need the owner, or another action, maps to nothing', () => {
    expect(map('issues', issuesEvent('opened', { labels: ['kind:feature'] }))).toEqual({
      kind: 'ignored',
      reason: 'no-notification',
    });
    expect(map('issues', issuesEvent('closed', { labels: ['kind:question'] }))).toEqual({
      kind: 'ignored',
      reason: 'no-notification',
    });
  });

  // `CHAT_TAB_ENABLED` (#203) is on since #17: the push lands on the project's chat.
  it('row 2: issue_comment.created with the PM marker → "PM replied" to the project\'s chat', () => {
    const result = map('issue_comment', issueCommentEvent({ body: `${PM_REPLY_MARKER}\nHere is the plan.` }));
    expect(result).toMatchObject({
      ...pushed('/p/storify/chat', { title: 'Storify · PM ответил' }),
    });
  });

  it('row 3: a run-log comment whose first line says paused → "team paused" to the board', () => {
    const paused = issueCommentEvent({ labels: ['team:run-log'], body: '⏸ paused by owner\nreason: demo' });
    expect(map('issue_comment', paused)).toMatchObject({
      ...pushed('/p/storify/board'),
    });

    const laterLine = issueCommentEvent({ labels: ['team:run-log'], body: 'started dev\nnot paused' });
    expect(map('issue_comment', laterLine)).toEqual({ kind: 'ignored', reason: 'no-notification' });
    const otherIssue = issueCommentEvent({ labels: ['kind:chore'], body: 'paused' });
    expect(map('issue_comment', otherIssue)).toEqual({ kind: 'ignored', reason: 'no-notification' });
  });

  it('row 4: the release PR into main opened or ready → go/no-go to the demo', () => {
    for (const action of ['opened', 'ready_for_review'] as const) {
      expect(map('pull_request', pullRequestEvent(action, { number: 77 }))).toMatchObject({
        ...pushed('/p/storify/demo', { body: '#77 Release 0.4.0' }),
      });
    }
    expect(map('pull_request', pullRequestEvent('opened', { base: 'dev' }))).toEqual({
      kind: 'ignored',
      reason: 'no-notification',
    });
  });

  it('row 5: the deploy workflow failed → "deploy failed: <env>" to the board', () => {
    expect(map('workflow_run', workflowRunEvent({ branch: 'main' }))).toMatchObject({
      ...pushed('/p/storify/board', { title: 'Storify · деплой упал: production' }),
    });
    expect(map('workflow_run', workflowRunEvent({ conclusion: 'success' }))).toEqual({
      kind: 'ignored',
      reason: 'no-notification',
    });
    expect(map('workflow_run', workflowRunEvent({ name: 'ci' }))).toEqual({
      kind: 'ignored',
      reason: 'no-notification',
    });
  });

  it('everything else maps to nothing', () => {
    expect(map('push', pushEvent('refs/heads/main'))).toEqual({ kind: 'ignored', reason: 'no-notification' });
  });

  it('writes the copy in the project language', () => {
    const result = map('issues', issuesEvent('opened', { labels: ['kind:question'] }), {
      ...project,
      language: 'en',
    });
    expect(result).toMatchObject(
      pushed('/p/storify/questions#42', { title: 'Storify · your decision is needed', lang: 'en' }),
    );
  });
});

describe('mapEvent — author gate (threat model row 4), one test per row', () => {
  const untrusted = { kind: 'ignored', reason: 'untrusted-author' };

  it('row 1: an outsider’s issue that needs the owner', () => {
    expect(map('issues', issuesEvent('opened', { labels: ['kind:question'], association: 'NONE' }))).toEqual(
      untrusted,
    );
  });

  it('row 2: an outsider’s comment carrying the PM marker', () => {
    const forged = issueCommentEvent({ body: PM_REPLY_MARKER, commentAssociation: 'NONE' });
    expect(map('issue_comment', forged)).toEqual(untrusted);
  });

  it('row 3: an outsider’s "paused" on the run log', () => {
    const forged = issueCommentEvent({
      labels: ['team:run-log'],
      body: 'paused',
      commentAssociation: 'CONTRIBUTOR',
    });
    expect(map('issue_comment', forged)).toEqual(untrusted);
  });

  it('row 4: an outsider’s PR into main', () => {
    expect(map('pull_request', pullRequestEvent('opened', { association: 'NONE' }))).toEqual(untrusted);
  });

  it('row 5: a deploy run from a fork', () => {
    expect(map('workflow_run', workflowRunEvent({ headRepo: 'stranger/storify' }))).toEqual(untrusted);
  });

  it('members and collaborators pass', () => {
    for (const association of ['MEMBER', 'COLLABORATOR'] as const) {
      expect(map('issues', issuesEvent('opened', { labels: ['kind:question'], association }))).toMatchObject({
        kind: 'push',
      });
    }
  });
});

describe('deep links', () => {
  it('are built from the slug and an integer only', () => {
    expect(deepLinkOf('storify', 'questions', 3)).toBe('/p/storify/questions#3');
    expect(settingsLinkOf('storify')).toBe('/settings/projects/storify');
    expect(() => deepLinkOf('../evil', 'chat')).toThrow();
    expect(() => settingsLinkOf('Evil/Slug')).toThrow();
  });
});

describe('mapEvent — which pushes are urgent (#221)', () => {
  it('the team paused itself, a release is ready and a question on a team:demo issue are urgent', () => {
    const paused = issueCommentEvent({ labels: ['team:run-log'], body: 'paused: 3 failed runs' });
    expect(map('issue_comment', paused)).toMatchObject({ kind: 'push', urgent: true });
    expect(map('pull_request', pullRequestEvent('opened'))).toMatchObject({ kind: 'push', urgent: true });
    const demo = issuesEvent('opened', { labels: ['kind:question', DEMO_LABEL] });
    expect(map('issues', demo)).toMatchObject({ kind: 'push', urgent: true });
  });

  it('an ordinary question, the PM reply and a failed deploy are not', () => {
    expect(map('issues', issuesEvent('opened', { labels: ['kind:question'] }))).toMatchObject({
      urgent: false,
    });
    expect(map('issue_comment', issueCommentEvent({ body: PM_REPLY_MARKER }))).toMatchObject({
      urgent: false,
    });
    expect(map('workflow_run', workflowRunEvent({ branch: 'main' }))).toMatchObject({ urgent: false });
  });
});

describe('the snooze gate — one row per (snoozed, urgent, allows urgent) combination (#221)', () => {
  const ordinary = (): JsonObject => issuesEvent('opened', { labels: ['kind:question'] });
  const urgent = (): JsonObject => issuesEvent('opened', { labels: ['kind:question', DEMO_LABEL] });
  const snoozedDrop = { kind: 'ignored', reason: 'snoozed' };

  it.each([
    // snoozed, urgent, allowsUrgent → delivered
    [false, false, false, true],
    [false, false, true, true],
    [false, true, false, true],
    [false, true, true, true],
    [true, false, false, false],
    [true, false, true, false],
    [true, true, false, false],
    [true, true, true, true],
  ])(
    'snoozed %s, urgent %s, allows urgent %s → delivered %s',
    (isSnoozed, isUrgent, allowsUrgent, delivered) => {
      const mapped = map('issues', isUrgent ? urgent() : ordinary());
      const result = applySnooze(mapped, { isSnoozed, allowsUrgent });
      if (delivered) {
        expect(result).toBe(mapped);
        expect(result).toMatchObject({ kind: 'push', urgent: isUrgent });
      } else {
        expect(result).toEqual(snoozedDrop);
      }
    },
  );

  it('leaves an event that maps to nothing as it was', () => {
    const untrusted = map(
      'issues',
      issuesEvent('opened', { labels: ['kind:question'], association: 'NONE' }),
    );
    expect(applySnooze(untrusted, { isSnoozed: true, allowsUrgent: false })).toEqual({
      kind: 'ignored',
      reason: 'untrusted-author',
    });
  });
});

// #1323 slice 4: the decision title for what the owner decides, «Как рекомендовано» only on the team's valid option card.
describe('mapEvent — decisions and the recommended action (#1323)', () => {
  const OPTION_BODY = [
    'Groomed by the PM.',
    '',
    '## Questions for the owner',
    '',
    '**Q1. Which storage do we use?**',
    '- (a) Cloudflare R2, free up to 10 GB (recommended)',
    '- (b) Self-hosted SeaweedFS',
    '',
    '**Your answer:** /approve takes every recommended option; /reject why drops it',
  ].join('\n');
  // Two recommended options: the section is there but invalid, so the console shows no option card.
  const INVALID_BODY = OPTION_BODY.replace(
    '(b) Self-hosted SeaweedFS',
    '(b) Self-hosted SeaweedFS (recommended)',
  );

  const notificationOf = (payload: JsonObject) => {
    const result = map('issues', payload);
    if (result.kind !== 'push') {
      throw new Error(`expected a push, got ${JSON.stringify(result)}`);
    }
    return result.notification.notification;
  };

  it('a trusted needs:owner item with valid owner questions gets the decision title and the button', () => {
    const shown = notificationOf(
      issuesEvent('opened', { number: 7, labels: ['needs:owner'], body: OPTION_BODY }),
    );
    expect(shown.title).toBe('Storify · нужно ваше решение');
    expect(shown.body).toBe('#7 Pick the onboarding copy');
    expect(shown.actions).toEqual([{ action: 'recommended', title: 'Как рекомендовано' }]);
    expect(shown.data.onActionClick.recommended).toEqual({
      operation: 'navigateLastFocusedOrOpen',
      url: '/p/storify/questions/recommended#7',
    });
    expect(shown.data.onActionClick.default.url).toBe('/p/storify/questions#7');
    // Nothing of the body reaches the payload.
    expect(JSON.stringify(shown)).not.toMatch(/Cloudflare|SeaweedFS|storage/);
  });

  it('a kind:question item with valid owner questions gets the button too', () => {
    const shown = notificationOf(issuesEvent('opened', { labels: ['kind:question'], body: OPTION_BODY }));
    expect(shown.actions).toHaveLength(1);
  });

  it('an invalid section gets no button', () => {
    for (const labels of [['needs:owner'], ['kind:question']]) {
      const shown = notificationOf(issuesEvent('opened', { labels, body: INVALID_BODY }));
      expect(shown.actions, labels.join()).toBeUndefined();
      expect(shown.data.onActionClick.recommended, labels.join()).toBeUndefined();
    }
  });

  it('a needs:owner item without owner questions is an action item: «нужен ваш ответ», no button', () => {
    const shown = notificationOf(issuesEvent('opened', { labels: ['needs:owner'] }));
    expect(shown.title).toBe('Storify · нужен ваш ответ');
    expect(shown.actions).toBeUndefined();
  });

  it('a question without a section is a decision without a button', () => {
    const shown = notificationOf(issuesEvent('opened', { labels: ['kind:question'] }));
    expect(shown.title).toBe('Storify · нужно ваше решение');
    expect(shown.actions).toBeUndefined();
  });

  it.each([
    ['a design', ['design:awaiting-approval', 'needs:owner']],
    ['a release', [DEMO_LABEL, 'needs:owner']],
  ])('%s gets the decision title without the button, valid questions or not', (_name, labels) => {
    const shown = notificationOf(issuesEvent('opened', { labels, body: OPTION_BODY }));
    expect(shown.title).toBe('Storify · нужно ваше решение');
    expect(shown.actions).toBeUndefined();
    expect(shown.data.onActionClick.recommended).toBeUndefined();
  });

  it('a needs:local item keeps «нужен ваш ответ» and has no button', () => {
    const shown = notificationOf(issuesEvent('opened', { labels: ['needs:local'], body: OPTION_BODY }));
    expect(shown.title).toBe('Storify · нужен ваш ответ');
    expect(shown.actions).toBeUndefined();
  });

  it('an outsider’s option card is no push at all, so never a button', () => {
    for (const association of ['NONE', 'CONTRIBUTOR'] as const) {
      expect(
        map('issues', issuesEvent('opened', { labels: ['needs:owner'], body: OPTION_BODY, association })),
      ).toEqual({ kind: 'ignored', reason: 'untrusted-author' });
    }
  });

  it('a PM reply or any other non-question push never carries the button', () => {
    const reply = map('issue_comment', issueCommentEvent({ body: `${PM_REPLY_MARKER}\n${OPTION_BODY}` }));
    expect(reply).toMatchObject({ kind: 'push' });
    if (reply.kind === 'push') {
      expect(reply.notification.notification.actions).toBeUndefined();
      expect(reply.notification.notification.data.onActionClick.recommended).toBeUndefined();
    }
  });
});
