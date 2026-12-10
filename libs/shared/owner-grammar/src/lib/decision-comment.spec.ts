import { DECISION_COMMENT_MAX_LENGTH, type OwnerDecisionRecord } from '@shared/contracts';
import { describe, expect, it } from 'vitest';
import fixtures from '../../fixtures/owner-decisions.json';
import { GrammarError } from './answer-comment';
import { commandLines } from './commands';
import { decisionComment, ownerDecisionOf } from './decision-comment';
import { ownerQuestionsCanonicalOf, ownerQuestionsRevisionOf } from './owner-questions-revision';

// #1323: the console defines these bytes (fixtures/owner-decisions.json); the plugin's port replays the same file.

const records = fixtures.comments.map(
  (row) => [row.name, row.record as OwnerDecisionRecord, row.body] as const,
);
const base = records[1]?.[1];
if (base === undefined) {
  throw new Error('fixture "one change, the words typed" is missing');
}

function refusalOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error: unknown) {
    if (error instanceof GrammarError) {
      return error.code;
    }
    throw error;
  }
}

describe('ownerQuestionsRevisionOf (fixtures)', () => {
  it.each(fixtures.revisions.map((row) => [row.name, row] as const))('%s', async (_name, row) => {
    expect(ownerQuestionsCanonicalOf(row.questions)).toBe(row.canonical);
    expect(await ownerQuestionsRevisionOf(row.questions)).toBe(row.revision);
  });

  it('reads a composed and a decomposed letter as one revision, and a moved recommendation as another', () => {
    const byName = new Map(fixtures.revisions.map((row) => [row.name, row.revision]));
    expect(byName.get('composed é (NFC)')).toBe(byName.get('decomposed é (NFD) reads as the composed one'));
    expect(byName.get('two questions, en')).not.toBe(
      byName.get('the recommendation moved: another revision'),
    );
  });
});

describe('decisionComment (fixtures)', () => {
  it.each(records)('%s', (_name, record, body) => {
    expect(decisionComment(record)).toBe(body);
  });

  it('round-trips: the reading gives back the questions, words, via, revision and date', () => {
    for (const [, record] of records) {
      const reading = ownerDecisionOf(decisionComment(record));
      expect(reading).toMatchObject({
        kind: 'decision',
        questions: record.questions,
        ownerSaid: record.ownerSaid.split(/\s+/u).join(' '),
        via: record.via,
        revision: record.revision,
        date: new Date(record.decidedAt).toISOString().slice(0, 10),
        channel: 'team console',
        note: '',
      });
    }
  });

  it('is a plain /approve to a reader that knows only commands; the Qn lines and the marker are no commands', () => {
    expect(commandLines(decisionComment(base))).toEqual([
      {
        command: 'approve',
        text: '— owner (2026-12-10, team console): «Ответить так. Давайте сначала без approver»',
      },
    ]);
  });

  it('refuses empty words, as answerComment does', () => {
    expect(refusalOf(() => decisionComment({ ...base, ownerSaid: ' \n ' }))).toBe('needs-words');
  });

  it('refuses a record past the comment limit instead of cutting it', () => {
    const long = 'x'.repeat(300);
    const options = 'abcdefgh'.split('').map((letter) => ({ letter, text: long }));
    const questions = Array.from({ length: 20 }, (_, index) => ({
      number: index + 1,
      text: 'q'.repeat(500),
      options,
      recommended: 'a',
      chosen: 'b',
    }));
    expect(refusalOf(() => decisionComment({ ...base, questions }))).toBe('too-long');
    expect(DECISION_COMMENT_MAX_LENGTH).toBeLessThan(65_536);
  });

  it.each([
    ['a gap in the numbering', { questions: base.questions.map((q) => ({ ...q, number: q.number + 1 })) }],
    [
      'a choice outside the options',
      { questions: [{ ...base.questions[0], chosen: 'c' }, base.questions[1]] },
    ],
    ['a two-line text', { questions: [{ ...base.questions[0], text: 'a\nb' }, base.questions[1]] }],
    ['a revision that is not hex', { revision: 'X'.repeat(64) }],
    ['no instant', { decidedAt: 'yesterday' }],
  ])('throws on a malformed record (a caller bug): %s', (_name, overrides) => {
    expect(() => decisionComment({ ...base, ...overrides } as OwnerDecisionRecord)).toThrow(Error);
    expect(() => decisionComment({ ...base, ...overrides } as OwnerDecisionRecord)).not.toThrow(GrammarError);
  });
});

describe('ownerDecisionOf (fixtures)', () => {
  it.each(fixtures.readings.map((row) => [row.name, row] as const))('%s', (_name, row) => {
    expect(ownerDecisionOf(row.body)).toEqual(row.expect);
  });

  it('covers every kind and every reason but too-long, which a body past 65 536 units gives', () => {
    const outcomes = new Set(
      fixtures.readings.map((row) => ('reason' in row.expect ? row.expect.reason : row.expect.kind)),
    );
    expect([...outcomes].sort()).toEqual(
      ['changed-lines', 'decision', 'head', 'head-only', 'marker', 'mismatch', 'none', 'summary'].sort(),
    );
    expect(ownerDecisionOf(`${decisionComment(base)}${' '.repeat(65_536)}`)).toEqual({
      kind: 'invalid',
      reason: 'too-long',
    });
  });

  it('reads a hostile body in bounded time', () => {
    const body = `/approve — owner (2026-12-10, team console): «${'«'.repeat(2000)}\n\n- Q1. ${'→ ('.repeat(20_000)}\n`;
    const started = performance.now();
    ownerDecisionOf(body);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
