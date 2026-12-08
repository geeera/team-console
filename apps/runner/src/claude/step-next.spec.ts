import { stepNextLineOf, stepNextMetricOf } from './step-next';

describe('stepNextLineOf', () => {
  it.each<[string, string, string | null]>([
    ['each valid value', 'Dispatched 2 items.\nnext: children', 'children'],
    ['review', 'next: review', 'review'],
    ['owner', 'Waiting for you.\nnext: owner', 'owner'],
    ['done', 'next: done', 'done'],
    ['blocked (#1126)', 'Item 7 is out of scope.\nnext: blocked', 'blocked'],
    ['trailing blank lines and spaces', 'Summary\n  next: done  \n\n', 'done'],
    ['CRLF line ends', 'Summary\r\nnext: owner\r\n', 'owner'],
    ['an unknown value', 'next: merge-everything', null],
    ['an upper-case value', 'next: DONE', null],
    ['a line that is not the last', 'next: done\nthen something else', null],
    ['decoration around the line', '**next: done**', null],
    ['a prefix before the line', 'Result next: done', null],
    ['no line at all', 'All good.', null],
    ['an empty message', '', null],
  ])('%s', (_, text, expected) => {
    expect(stepNextLineOf(text)).toBe(expected);
  });
});

describe('stepNextMetricOf', () => {
  it('sets next for an orchestrate step', () => {
    expect(stepNextMetricOf('orchestrate', 'next: owner')).toEqual({ next: 'owner' });
  });

  it('sets nothing for an orchestrate step without a valid line', () => {
    expect(stepNextMetricOf('orchestrate', 'next: later')).toEqual({});
  });

  it.each(['task', 'review', 'slot-dev'] as const)('sets nothing for a %s job, whatever its text', (kind) => {
    expect(stepNextMetricOf(kind, 'next: done')).toEqual({});
  });
});
