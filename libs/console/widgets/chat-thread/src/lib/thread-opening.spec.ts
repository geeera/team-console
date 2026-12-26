import { OPENING_GAP_PX, openingScrollTopOf, opensAtFirstLine, type ThreadOpening } from './thread-opening';

const opening = (overrides: Partial<ThreadOpening> = {}): ThreadOpening => ({
  newestIsReply: true,
  rowTop: 3000,
  rowHeight: 1400,
  viewportHeight: 900,
  scrollHeight: 4400,
  ...overrides,
});

describe('thread opening (#1643)', () => {
  it('opens a reply taller than the window at its first line, a gap above it', () => {
    expect(opensAtFirstLine(opening())).toBe(true);
    expect(openingScrollTopOf(opening())).toBe(3000 - OPENING_GAP_PX);
  });

  it('opens at the end when the reply fits the window, even with the composer over its end', () => {
    expect(opensAtFirstLine(opening({ rowHeight: 852 }))).toBe(false);
    expect(openingScrollTopOf(opening({ rowHeight: 852 }))).toBe(4400);
    expect(opensAtFirstLine(opening({ rowHeight: 853 }))).toBe(true);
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
});
