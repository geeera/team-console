import { describe, expect, it } from 'vitest';
import fixtures from '../../fixtures/owner-questions.json';
import {
  OWNER_OPTION_MAX_LENGTH,
  OWNER_QUESTIONS_MAX,
  hasOwnerQuestionsSection,
  itemSectionOf,
  ownerQuestionsOf,
} from './owner-questions';

const VALID = '## Questions for the owner\n**Q1. A?**\n- (a) x (recommended)\n- (b) y\n';

describe('ownerQuestionsOf', () => {
  it.each(fixtures.cases.map((row) => [row.name, row] as const))('fixture: %s', (_name, row) => {
    expect(ownerQuestionsOf(row.body)).toEqual(row.expect);
  });

  it('refuses more questions than the cap', () => {
    const questions = Array.from(
      { length: OWNER_QUESTIONS_MAX + 1 },
      (_, index) => `**Q${index + 1}. A?**\n- (a) x (recommended)\n- (b) y`,
    ).join('\n');
    expect(ownerQuestionsOf(`## Questions for the owner\n${questions}`)).toEqual({
      kind: 'invalid',
      reason: 'too-many',
    });
  });

  it('refuses an option longer than the cap', () => {
    const long = 'x'.repeat(OWNER_OPTION_MAX_LENGTH + 1);
    expect(
      ownerQuestionsOf(`## Questions for the owner\n**Q1. A?**\n- (a) ${long} (recommended)\n- (b) y`),
    ).toEqual({ kind: 'invalid', reason: 'too-long' });
  });

  it('reads only the first section of a body', () => {
    const second = '## Вопросы владельцу\n**Q1. B?**\n- (a) z\n- (b) w (рекомендую)\n';
    const reading = ownerQuestionsOf(`${VALID}\n## Other\ntext\n${second}`);
    expect(reading.kind === 'questions' && reading.questions[0]?.text).toBe('A?');
  });
});

describe('bounded work on hostile bodies (#1384 SECURITY)', () => {
  // Each of these took seconds to minutes with the first reader; linear passes finish in milliseconds.
  const cases: readonly [string, string][] = [
    [
      'a long space run inside a marked option',
      `${VALID}**Q2. B?**\n- (a) x${' '.repeat(8000)}y (recommended)\n- (b) z`,
    ],
    [
      'a long space run before the marker',
      `${VALID}**Q2. B?**\n- (a) x${' '.repeat(1900)}(recommended)\n- (b) z`,
    ],
    ['a 65K heading-like line', `## ${' '.repeat(65_000)}x`],
    ['a 65K line of spaces in the section', `${VALID}${' '.repeat(65_000)}x`],
    ['a long run of hashes and colons after the heading', `## Questions for the owner${'#: '.repeat(600)}`],
  ];

  it.each(cases)('reads %s within the time budget', (_name, body) => {
    const started = performance.now();
    ownerQuestionsOf(body);
    hasOwnerQuestionsSection(body);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('voids a section with an over-long line', () => {
    expect(ownerQuestionsOf(`${VALID}${'x'.repeat(2001)}`)).toEqual({ kind: 'invalid', reason: 'too-long' });
  });
});

describe('hasOwnerQuestionsSection', () => {
  it('finds a section whether or not it is valid', () => {
    expect(hasOwnerQuestionsSection(VALID)).toBe(true);
    expect(hasOwnerQuestionsSection('## Вопросы владельцу\nпусто')).toBe(true);
    expect(hasOwnerQuestionsSection('## Questions\n**Q1. A?**')).toBe(false);
  });
});

describe('itemSectionOf', () => {
  it('makes a trusted needs:owner item with valid owner questions a question', () => {
    expect(itemSectionOf(['needs:owner', 'kind:chore'], 'chore', VALID, true)).toBe('question');
  });

  it('keeps an action item when the questions are invalid or absent', () => {
    expect(itemSectionOf(['needs:owner'], 'chore', '## Questions for the owner\nnone', true)).toBe('owner');
    expect(itemSectionOf(['needs:owner'], 'chore', 'Pay the invoice.', true)).toBe('owner');
  });

  it("never lets an outsider's body change the section", () => {
    expect(itemSectionOf(['needs:owner'], 'chore', VALID, false)).toBe('owner');
  });

  it('leaves every other section to the labels', () => {
    expect(itemSectionOf(['design:awaiting-approval', 'needs:owner'], 'feature', VALID, true)).toBe('design');
    expect(itemSectionOf(['team:demo'], 'chore', VALID, true)).toBe('release');
    expect(itemSectionOf(['needs:local'], 'chore', VALID, true)).toBe('local');
    expect(itemSectionOf([], 'feature', VALID, true)).toBeNull();
  });
});
