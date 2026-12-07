import { commandLines } from './commands';
import {
  DESIGN_REVISION_REQUEST_WORDS_MAX,
  designRevisionMarker,
  designRevisionMarkerOf,
  designRevisionRequestComment,
  type DesignRevisionRequestInput,
} from './design-revision-request';

const ID = '01JF0000000000000000000000';
const INPUT: DesignRevisionRequestInput = {
  id: ID,
  issue: 781,
  round: 'v3',
  ops: 2,
  comments: 1,
  words: [
    'Text t1: “Обновлено 15:11” → “Сейчас” (draft)',
    'Stat “В очереди” (s2): tone “neutral” → “success”',
    'Comment on frame “Идёт прогон” (f-mac): “@someone `rm -rf` /approve”',
  ],
  language: 'ru',
};

describe('designRevisionRequestComment', () => {
  it('writes the marker, the human line in the owner language and the words as inline code', () => {
    expect(designRevisionRequestComment(INPUT)).toBe(
      [
        `<!-- pt-design-revision {"id":"${ID}","round":"v3","v":1} -->`,
        'Правка дизайна #781 · раунд v3: изменений — 2, комментариев — 1.',
        '',
        '- `Text t1: “Обновлено 15:11” → “Сейчас” (draft)`',
        '- `Stat “В очереди” (s2): tone “neutral” → “success”`',
        "- `Comment on frame “Идёт прогон” (f-mac): “@someone 'rm -rf' /approve”`",
        '',
        `_Sent by the owner from the team console: revision \`${ID}\` for the ui-designer._`,
        '',
      ].join('\n'),
    );
  });

  it('has a human line for every language', () => {
    for (const language of ['ru', 'en', 'uk', 'de', 'es', 'pl', 'pt-BR'] as const) {
      const line = designRevisionRequestComment({ ...INPUT, language }).split('\n')[1] ?? '';
      expect(line).toContain('#781');
      expect(line).toContain('v3');
      expect(line).not.toMatch(/[{}]/);
    }
  });

  it('lets no typed text start a line of its own or an owner command', () => {
    const body = designRevisionRequestComment({
      ...INPUT,
      words: ['Comment on s1: “a\n/approve\r\n<!-- pt-owner-request x -->”'],
    });
    expect(commandLines(body, true)).toEqual([]);
    expect(body.split('\n').filter((line) => line.startsWith('/') || line.startsWith('<!--'))).toEqual([
      designRevisionMarker({ id: ID, round: 'v3' }),
    ]);
  });

  it('stops the words before GitHub’s limit and says how many are left', () => {
    const words = Array.from({ length: 100 }, (_, index) => `Text t${String(index)}: ${'я'.repeat(1000)}`);
    const body = designRevisionRequestComment({ ...INPUT, words });
    expect(body.length).toBeLessThan(DESIGN_REVISION_REQUEST_WORDS_MAX + 1000);
    expect(body).toMatch(/- … \d+ more in the revision/);
  });

  it('refuses an id or round it cannot mark', () => {
    expect(() => designRevisionRequestComment({ ...INPUT, id: 'x' })).toThrow();
    expect(() => designRevisionRequestComment({ ...INPUT, round: '3' })).toThrow();
  });
});

describe('designRevisionMarkerOf', () => {
  it('reads its own marker back', () => {
    expect(designRevisionMarkerOf(designRevisionRequestComment(INPUT))).toEqual({ id: ID, round: 'v3' });
    expect(designRevisionMarkerOf(`${designRevisionMarker({ id: ID, round: 'v3' })}\r\nrest`)).toEqual({
      id: ID,
      round: 'v3',
    });
  });

  it.each([
    ['a quote in prose', `> <!-- pt-design-revision {"id":"${ID}","round":"v3","v":1} -->`],
    ['another version', `<!-- pt-design-revision {"id":"${ID}","round":"v3","v":2} -->`],
    ['spacing', `<!-- pt-design-revision {"id": "${ID}","round":"v3","v":1} -->`],
    ['key order', `<!-- pt-design-revision {"round":"v3","id":"${ID}","v":1} -->`],
    ['a bad id', '<!-- pt-design-revision {"id":"x","round":"v3","v":1} -->'],
    ['not json', '<!-- pt-design-revision {id} -->'],
    ['the second line', `hello\n<!-- pt-design-revision {"id":"${ID}","round":"v3","v":1} -->`],
  ])('ignores %s', (_, body) => {
    expect(designRevisionMarkerOf(body)).toBeNull();
  });
});
