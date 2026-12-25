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

const CLEAR = String.raw`(?:transparent|#0000(?:0000)?|rgba?\(\s*0[\s,]+0[\s,]+0\s*[,/]\s*0\s*\))`;
const GRADIENT = String.raw`(?<![\w-])(?:repeating-)?linear-gradient\(\s*${STRAIGHT}`;

/** The line first, then nothing; and the same drawn the other way round. */
const LINE_GRIDS = [
  new RegExp(
    String.raw`${GRADIENT}${COLOUR}\s+(?:0(?:px)?\s+)?(${LINE_WIDTH})\s*,\s*${CLEAR}\s+(?:0|\1)(?![\w.])`,
    'gi',
  ),
  new RegExp(
    String.raw`${GRADIENT}${CLEAR}\s+(?:0(?:px)?\s+)?(\d*\.?\d+px|var\([\w-]+\)|calc\((?:[^()]|\([^()]*\))*\))\s*,\s*(?!${CLEAR})${COLOUR}\s+(?:0|\1)(?![\w.])`,
    'gi',
  ),
];

/** Comments become spaces, so a gradient in one is no finding and the line numbers stay. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));

export function findLineGrids(source: string): LineGrid[] {
  const code = withoutComments(source);
  return LINE_GRIDS.flatMap((pattern) => [...code.matchAll(pattern)])
    .sort((a, b) => a.index - b.index)
    .map((match) => ({
      line: code.slice(0, match.index).split('\n').length,
      snippet: match[0].replace(/\s+/g, ' ').slice(0, 80),
    }));
}
