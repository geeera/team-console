import type { OwnerDecisionRecord } from '@shared/contracts';
import { describe, expect, it } from 'vitest';
import readings from '../../fixtures/decision-log-readings.json';
import decisions from '../../fixtures/owner-decisions.json';
import { answerComment } from './answer-comment';
import { decisionComment, ownerDecisionOf } from './decision-comment';
import { ownerAnswerReadingOf } from './decision-log-reading';

// #1327: the log's one reader of a GitHub comment. Its own fixture pins every form; #1323's fixture is replayed
// through it so the record's reading never drifts from `ownerDecisionOf`.

describe('ownerAnswerReadingOf (decision-log-readings.json)', () => {
  it('covers every form the log stores and every reason a body is none', () => {
    const kinds = new Set(readings.cases.map((row) => row.expect.kind));
    expect([...kinds].sort()).toEqual(['decision', 'head-only', 'invalid', 'legacy', 'none', 'plain']);
    expect(readings.cases.length).toBeGreaterThanOrEqual(14);
  });

  it.each(readings.cases.map((row) => [row.name, row] as const))('%s', (_, row) => {
    expect(ownerAnswerReadingOf(row.body)).toEqual(row.expect);
  });
});

/** What #1323's `none` readings are to the log: a form `ownerDecisionOf` leaves to it, or still nothing. */
const NONE_READINGS: Readonly<Record<string, string>> = {
  'a quoted head is no command': 'none',
  'a team note header voids the commands (same account)': 'none',
  "the console's plain answer is not a decision": 'legacy',
  'a plain approve with a Qn line': 'plain',
  'a reject first': 'plain',
};

describe('ownerAnswerReadingOf replays owner-decisions.json', () => {
  it.each(decisions.readings.map((row) => [row.name, row] as const))('%s', (_, row) => {
    const reading = ownerAnswerReadingOf(row.body);
    if (row.expect.kind === 'none') {
      expect(reading.kind).toBe(NONE_READINGS[row.name]);
    } else if (row.expect.kind === 'head-only') {
      expect(reading).toEqual({ ...row.expect, command: 'approve' });
    } else {
      expect(reading).toEqual(row.expect);
      expect(reading).toEqual(ownerDecisionOf(row.body));
    }
  });

  it('reads every record the console writes as that decision', () => {
    for (const row of decisions.comments) {
      const body = decisionComment(row.record as OwnerDecisionRecord);
      expect(ownerAnswerReadingOf(body)).toEqual(ownerDecisionOf(body));
    }
  });
});

describe('ownerAnswerReadingOf over answerComment', () => {
  it('reads each plain answer the console writes as legacy, with its command, reason and words', () => {
    const cases = [
      { command: 'approve', section: 'question', text: '' },
      { command: 'reject', section: 'design', text: 'the contrast is too low' },
      { command: 'go', section: 'release', text: '' },
      { command: 'no-go', section: 'release', text: 'wait for the fix' },
      { command: 'override', section: 'release', text: 'known flake' },
      { command: 'done', section: 'owner', text: 'the secret is set' },
    ] as const;
    for (const { command, section, text } of cases) {
      const body = answerComment({ command, text, ownerSaid: 'Слова  владельца', section, via: 'console' });
      expect(ownerAnswerReadingOf(body)).toEqual({
        kind: 'legacy',
        command,
        text,
        ownerSaid: 'Слова владельца',
        channel: 'team console',
      });
    }
  });

  it('never reads a command out of a code block, however the trailer looks', () => {
    const body = '```\n/approve\n```\n\n_Answered by the owner in the team console: «да»_\n';
    expect(ownerAnswerReadingOf(body)).toEqual({ kind: 'none' });
  });
});
