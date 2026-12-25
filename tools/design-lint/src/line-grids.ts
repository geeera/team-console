/**
 * Finds a line grid drawn as a background (#1641): a hairline gradient, one coloured line and then transparent, that
 * repeats over a surface. The owner found text on one hard to read, so no surface in the console has it. A diagonal
 * hatch that marks a state (a frozen day, a limit warning) is not a page grid and passes.
 */
export interface LineGrid {
  readonly line: number;
  readonly snippet: string;
}

const LINE_WIDTH = String.raw`(?:\d*\.?\d+px|var\(--border-w[\w-]*\))`;
/** A colour as the stylesheets write it: a token, a function or a word. */
const COLOUR = String.raw`(?:[\w-]+\((?:[^()]|\([^()]*\))*\)|#[\da-f]+|[a-z]+)`;
/** `0deg`, `90deg`, `to right` and their like; a diagonal angle does not match, so a hatch passes. */
const STRAIGHT = String.raw`(?:(?:-?(?:0|90|180|270)deg|0|to\s+(?:top|right|bottom|left))\s*,\s*)?`;

const LINE_GRID = new RegExp(
  String.raw`(?<![\w-])(?:repeating-)?linear-gradient\(\s*${STRAIGHT}${COLOUR}\s+(?:0(?:px)?\s+)?(${LINE_WIDTH})\s*,\s*transparent\s+(?:0|\1)(?![\w.])`,
  'gi',
);

export function findLineGrids(source: string): LineGrid[] {
  return [...source.matchAll(LINE_GRID)].map((match) => ({
    line: source.slice(0, match.index).split('\n').length,
    snippet: match[0].replace(/\s+/g, ' ').slice(0, 80),
  }));
}
