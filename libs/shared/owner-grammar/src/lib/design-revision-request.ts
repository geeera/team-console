import type { Language } from '@shared/contracts';

/**
 * The request to the designer agent for a design revision (#1171, #780 S6; addendum §4 step 2), posted on the issue
 * with the owner's token through the owner-request path, read by the plugin's ui-designer step (#1172, S7):
 *
 *   line 1: <!-- pt-design-revision {"id":"01J…","round":"v3","v":1} -->
 *   line 2: one human line in the project's `owner.language` with the counts
 *   then the changes in words (English, for the agent), one list item each, every line in inline code
 *
 * The marker carries ids only; the job reads the revision itself with `GET …/designs/:issue/revisions/:id`. The parser
 * anchors on the whole first line and accepts only the canonical JSON, as the owner-request marker does.
 */

export interface DesignRevisionRequestInput {
  /** The revision's ULID. */
  readonly id: string;
  readonly issue: number;
  readonly round: string;
  readonly ops: number;
  readonly comments: number;
  /** `designRevisionWordsOf`: one line each, owner text already quoted on one line. */
  readonly words: readonly string[];
  readonly language: Language;
}

export interface DesignRevisionMarker {
  readonly id: string;
  readonly round: string;
}

const MARKER = /^<!-- pt-design-revision (\{[^\n]*\}) -->$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ROUND = /^v[1-9][0-9]{0,2}$/;
/** The words in a comment stop here, well under GitHub's 65,536 characters; the rest are in the console. */
export const DESIGN_REVISION_REQUEST_WORDS_MAX = 30_000;

const HUMAN_LINES: Readonly<Record<Language, string>> = {
  ru: 'Правка дизайна #{issue} · раунд {round}: изменений — {ops}, комментариев — {comments}.',
  en: 'Design revision #{issue} · round {round}: changes: {ops}, comments: {comments}.',
  uk: 'Правка дизайну #{issue} · раунд {round}: змін — {ops}, коментарів — {comments}.',
  de: 'Design-Überarbeitung #{issue} · Runde {round}: Änderungen: {ops}, Kommentare: {comments}.',
  es: 'Revisión del diseño #{issue} · ronda {round}: cambios: {ops}, comentarios: {comments}.',
  pl: 'Poprawka projektu #{issue} · runda {round}: zmiany: {ops}, komentarze: {comments}.',
  'pt-BR': 'Revisão do design #{issue} · rodada {round}: alterações: {ops}, comentários: {comments}.',
};

export function designRevisionMarker(marker: DesignRevisionMarker): string {
  return `<!-- pt-design-revision {"id":"${marker.id}","round":"${marker.round}","v":1} -->`;
}

/**
 * One words line as inline code: GitHub renders it literally, so owner text makes no mention, link, markup or
 * command. A backtick cannot close the span early; a line break cannot start a new line.
 */
function codeLine(line: string): string {
  return `- \`${line.replace(/`/g, "'").replace(/[\r\n\u2028\u2029]+/g, ' ')}\``;
}

/** The comment the console posts on the owner's token. */
export function designRevisionRequestComment(input: DesignRevisionRequestInput): string {
  if (!ULID.test(input.id) || !ROUND.test(input.round)) {
    throw new Error('a design revision request needs a ULID and a round');
  }
  const human = HUMAN_LINES[input.language]
    .replace('{issue}', String(input.issue))
    .replace('{round}', input.round)
    .replace('{ops}', String(input.ops))
    .replace('{comments}', String(input.comments));
  const lines: string[] = [];
  let length = 0;
  for (const line of input.words) {
    const item = codeLine(line);
    if (length + item.length > DESIGN_REVISION_REQUEST_WORDS_MAX) {
      lines.push(`- … ${String(input.words.length - lines.length)} more in the revision`);
      break;
    }
    lines.push(item);
    length += item.length + 1;
  }
  return [
    designRevisionMarker(input),
    human,
    '',
    ...lines,
    '',
    `_Sent by the owner from the team console: revision \`${input.id}\` for the ui-designer._`,
    '',
  ].join('\n');
}

/** The marker in a comment, or `null`: the first line, canonical JSON, a ULID, a round and `v` 1 only. */
export function designRevisionMarkerOf(body: string): DesignRevisionMarker | null {
  const first = body.split('\n', 1)[0] ?? '';
  const raw = MARKER.exec(first.endsWith('\r') ? first.slice(0, -1) : first)?.[1];
  if (raw === undefined) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const { id, round } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !ULID.test(id) || typeof round !== 'string' || !ROUND.test(round)) {
    return null;
  }
  const marker = { id, round };
  return designRevisionMarker(marker) === `<!-- pt-design-revision ${raw} -->` ? marker : null;
}
