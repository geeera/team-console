import {
  firstLineScrollTopOf,
  openingScrollTopOf,
  opensAtFirstLine,
  type ThreadOpening,
} from './thread-opening';

const opening = (overrides: Partial<ThreadOpening> = {}): ThreadOpening => ({
  newestIsReply: true,
  rowTop: 3000,
  rowHeight: 1400,
  viewportHeight: 900,
  clearTop: 20,
  coveredBottom: 100,
  scrollHeight: 4400,
  ...overrides,
});

describe('thread opening (#1643)', () => {
  it('opens a reply taller than the window at its first line, clear of the sticky top bar', () => {
    expect(opensAtFirstLine(opening())).toBe(true);
    expect(openingScrollTopOf(opening())).toBe(2980);
    expect(openingScrollTopOf(opening({ clearTop: 73 }))).toBe(2927);
  });

  it('opens at the end when the reply fits between the top bar and the composer', () => {
    expect(opensAtFirstLine(opening({ rowHeight: 780 }))).toBe(false);
    expect(openingScrollTopOf(opening({ rowHeight: 780 }))).toBe(4400);
    expect(opensAtFirstLine(opening({ rowHeight: 781 }))).toBe(true);
  });

  it('opens at the end when the newest row is the owner’s, however tall', () => {
    expect(openingScrollTopOf(opening({ newestIsReply: false }))).toBe(4400);
  });

  it('opens at the end when the layout has no heights yet (a hidden tab, a spec)', () => {
    expect(openingScrollTopOf(opening({ rowHeight: 0 }))).toBe(4400);
    expect(openingScrollTopOf(opening({ viewportHeight: 0 }))).toBe(4400);
  });

  it('never asks for a negative scroll position', () => {
    expect(openingScrollTopOf(opening({ rowTop: 4 }))).toBe(0);
  });

  it('takes «Новый ответ» to the first line of a reply of any height, clear of the top bar (#1644)', () => {
    expect(firstLineScrollTopOf(opening({ rowHeight: 120 }))).toBe(2980);
    expect(firstLineScrollTopOf(opening({ rowTop: 4 }))).toBe(0);
  });
});
