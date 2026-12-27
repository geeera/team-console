import { MARKDOWN_MAX_LENGTH } from './plain-text';

/*
 * A Markdown section by its heading, for hostile text: one pass over the lines, `indexOf` and character tests only,
 * no regular expression, so no input makes the work grow faster than its length. The rules follow CommonMark as far
 * as a reader of the rendered page would see a heading: up to three spaces of indent, a fence hides its lines, an
 * HTML comment hides what it covers (and is left out of the section, as the rendered page leaves it out).
 */

const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';

interface Fence {
  readonly char: string;
  readonly length: number;
}

interface AtxHeading {
  readonly level: number;
  readonly text: string;
}

const isBlankChar = (char: string | undefined): boolean => char === ' ' || char === '\t';

/** The lines of `text`, split on CRLF, CR or LF. */
function linesOf(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\n' || char === '\r') {
      lines.push(text.slice(start, index));
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      start = index + 1;
    }
  }
  lines.push(text.slice(start));
  return lines;
}

/** Leading spaces up to four; four or a tab make an indented code line, never structure. */
function indentOf(line: string): number | null {
  let index = 0;
  while (index < 4 && line[index] === ' ') {
    index += 1;
  }
  return index === 4 || line[index] === '\t' ? null : index;
}

/** The run of `char` from `from`. */
function runOf(line: string, from: number, char: string): number {
  let end = from;
  while (line[end] === char) {
    end += 1;
  }
  return end - from;
}

function isBlankFrom(line: string, from: number): boolean {
  for (let index = from; index < line.length; index += 1) {
    if (!isBlankChar(line[index])) {
      return false;
    }
  }
  return true;
}

function fenceOpenOf(line: string): Fence | null {
  const indent = indentOf(line);
  const char = indent === null ? undefined : line[indent];
  if (indent === null || (char !== '`' && char !== '~')) {
    return null;
  }
  const length = runOf(line, indent, char);
  if (length < 3) {
    return null;
  }
  // A backtick fence's info string holds no backtick (CommonMark 4.5).
  if (char === '`' && line.indexOf('`', indent + length) !== -1) {
    return null;
  }
  return { char, length };
}

function closesFence(line: string, fence: Fence): boolean {
  const indent = indentOf(line);
  if (indent === null || line[indent] !== fence.char) {
    return false;
  }
  const length = runOf(line, indent, fence.char);
  return length >= fence.length && isBlankFrom(line, indent + length);
}

/** `## Title ##` → level 2, `Title`: the closing hashes go only when a blank separates them from the words. */
function atxHeadingOf(line: string): AtxHeading | null {
  const indent = indentOf(line);
  if (indent === null || line[indent] !== '#') {
    return null;
  }
  const level = runOf(line, indent, '#');
  const after = indent + level;
  if (level > 6 || (after < line.length && !isBlankChar(line[after]))) {
    return null;
  }
  const content = line.slice(after).trim();
  let end = content.length;
  while (end > 0 && content[end - 1] === '#') {
    end -= 1;
  }
  if (end === 0) {
    return { level, text: '' };
  }
  return { level, text: isBlankChar(content[end - 1]) ? content.slice(0, end).trimEnd() : content };
}

/** A setext underline (`===` or `---`); it makes a heading of the paragraph line above it. */
function isSetextUnderline(line: string): boolean {
  const indent = indentOf(line);
  const char = indent === null ? undefined : line[indent];
  if (indent === null || (char !== '=' && char !== '-')) {
    return false;
  }
  return isBlankFrom(line, indent + runOf(line, indent, char));
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

/** A line that can be the text of a setext heading: plain paragraph text, not a list item, quote or other block. */
function isParagraphLine(line: string): boolean {
  const indent = indentOf(line);
  if (indent === null || isBlankFrom(line, 0)) {
    return false;
  }
  const first = line[indent];
  if (first === '>' || first === '<' || first === '|' || atxHeadingOf(line) !== null) {
    return false;
  }
  if (
    (first === '-' || first === '*' || first === '+') &&
    (isBlankChar(line[indent + 1]) || indent + 1 === line.length)
  ) {
    return false;
  }
  let digits = indent;
  while (isDigit(line[digits]) && digits - indent < 9) {
    digits += 1;
  }
  const marker = line[digits];
  return !(
    digits > indent &&
    (marker === '.' || marker === ')') &&
    (isBlankChar(line[digits + 1]) || digits + 1 === line.length)
  );
}

/** Spaces and tabs as one space, trimmed, lower case: `##  For The Owner  ##` names `for the owner`. */
function headingKeyOf(text: string): string {
  let key = '';
  let pendingSpace = false;
  for (const char of text) {
    if (isBlankChar(char)) {
      pendingSpace = key !== '';
      continue;
    }
    key += pendingSpace ? ` ${char}` : char;
    pendingSpace = false;
  }
  return key.toLowerCase();
}

/** One line with its HTML comment parts removed, and whether a comment is still open at its end. */
function withoutComments(
  line: string,
  inComment: boolean,
): { readonly visible: string; readonly inComment: boolean } {
  let visible = '';
  let open = inComment;
  let index = 0;
  while (index < line.length) {
    if (open) {
      const close = line.indexOf(COMMENT_CLOSE, index);
      if (close === -1) {
        return { visible, inComment: true };
      }
      index = close + COMMENT_CLOSE.length;
      open = false;
    } else {
      const start = line.indexOf(COMMENT_OPEN, index);
      if (start === -1) {
        return { visible: visible + line.slice(index), inComment: false };
      }
      visible += line.slice(index, start);
      index = start + COMMENT_OPEN.length;
      open = true;
    }
  }
  return { visible, inComment: open };
}

/** One line of the source and what it is to a reader of the rendered page. */
interface MarkdownLine {
  readonly raw: string;
  /** The line without its HTML comment parts; a fenced line as written. */
  readonly visible: string;
  readonly heading: AtxHeading | null;
  readonly setextUnderline: boolean;
  /** Paragraph text: with an underline below it, it is a setext heading. */
  readonly paragraph: boolean;
}

function markdownLinesOf(markdown: string): MarkdownLine[] {
  const source = markdown.length > MARKDOWN_MAX_LENGTH ? markdown.slice(0, MARKDOWN_MAX_LENGTH) : markdown;
  const lines: MarkdownLine[] = [];
  let fence: Fence | null = null;
  let inComment = false;
  for (const raw of linesOf(source)) {
    const fenced: MarkdownLine = {
      raw,
      visible: raw,
      heading: null,
      setextUnderline: false,
      paragraph: false,
    };
    if (fence !== null) {
      if (closesFence(raw, fence)) {
        fence = null;
      }
      lines.push(fenced);
      continue;
    }
    const startedInComment = inComment;
    const opened = startedInComment ? null : fenceOpenOf(raw);
    if (opened !== null) {
      fence = opened;
      lines.push(fenced);
      continue;
    }
    const stripped = withoutComments(raw, inComment);
    inComment = stripped.inComment;
    const indent = indentOf(raw);
    // A line that opens or closes an HTML block (a comment at its start) is never a heading.
    const structural = !startedInComment && !(indent !== null && raw.startsWith(COMMENT_OPEN, indent));
    lines.push({
      raw,
      visible: stripped.visible,
      heading: structural ? atxHeadingOf(stripped.visible) : null,
      setextUnderline: structural && isSetextUnderline(stripped.visible),
      paragraph: structural && isParagraphLine(stripped.visible),
    });
  }
  return lines;
}

/** Where the section under the heading at `start` ends: the index of the next heading's first line, or the end. */
function sectionEndOf(lines: readonly MarkdownLine[], start: number): number {
  let paragraphs = 0;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.heading !== null) {
      return index;
    }
    if (line.setextUnderline && paragraphs > 0) {
      // The underline makes a heading of the paragraph above it, which is then not the section's text.
      return index - paragraphs;
    }
    paragraphs = line.paragraph ? paragraphs + 1 : 0;
  }
  return lines.length;
}

const isSectionHeading = (line: MarkdownLine, wanted: string): boolean =>
  line.heading?.level === 2 && headingKeyOf(line.heading.text) === wanted;

/**
 * The body of the first level-2 section of `markdown` whose heading reads `heading` (case and runs of blanks aside,
 * closing hashes dropped): from the line after that heading up to the next heading of any level (ATX or setext) or
 * the end. A heading inside a fenced code block or an HTML comment is not one; HTML comments are left out of the
 * result, fences stay as written. `null` when there is no such heading. Reads at most `MARKDOWN_MAX_LENGTH`
 * characters of `markdown`. The result is raw text: clean it before showing it, and show it as text only.
 */
export function markdownSectionOf(markdown: string, heading: string): string | null {
  const wanted = headingKeyOf(heading);
  const lines = markdownLinesOf(markdown);
  const start = lines.findIndex((line) => isSectionHeading(line, wanted));
  return start === -1
    ? null
    : lines
        .slice(start + 1, sectionEndOf(lines, start))
        .map((line) => line.visible)
        .join('\n');
}

/**
 * `markdown` without every section `markdownSectionOf` would take for `heading`, its heading line included. The rest
 * is as written, HTML comments too: text a reader of the page would not see stays visible to one of the source. Reads
 * at most `MARKDOWN_MAX_LENGTH` characters.
 */
export function withoutMarkdownSection(markdown: string, heading: string): string {
  const wanted = headingKeyOf(heading);
  const lines = markdownLinesOf(markdown);
  const kept: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) {
      break;
    }
    if (isSectionHeading(line, wanted)) {
      index = sectionEndOf(lines, index);
    } else {
      kept.push(line.raw);
      index += 1;
    }
  }
  return kept.join('\n');
}
