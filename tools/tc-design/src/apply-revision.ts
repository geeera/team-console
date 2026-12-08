import {
  checkDesignDoc,
  checkDesignRevisionInput,
  parseDesignDoc,
  replayDesignOps,
  type DesignDocument,
  type DesignRevisionComment,
} from '@shared/contracts';

/** One op of the revision as the designer reads it: its index and the console's words for it. */
export interface RevisionLine {
  readonly index: number;
  readonly words: string;
}

export type RevisionApplied =
  | {
      readonly ok: true;
      /** The round's document with every op that still fits applied, checked whole. */
      readonly doc: DesignDocument;
      readonly applied: readonly RevisionLine[];
      /** Ops that no longer fit the file (its node is gone, it already says that): never dropped silently. */
      readonly failed: readonly RevisionLine[];
      readonly comments: readonly DesignRevisionComment[];
      readonly note: string | null;
    }
  | { readonly ok: false; readonly detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsedJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false };
    throw error;
  }
}

/**
 * The words the console stored for op `index`, when they line up with the ops (one line per op, then one per comment);
 * otherwise the op's place only. Words are the owner's text quoted by the console, so they are reported, never run.
 */
function wordsOf(words: unknown, opCount: number, commentCount: number): (index: number) => string {
  const lines =
    Array.isArray(words) &&
    words.length === opCount + commentCount &&
    words.every((line) => typeof line === 'string')
      ? (words as string[])
      : null;
  return (index) => lines?.[index] ?? `ops[${String(index)}]`;
}

/**
 * A design revision (`GET …/designs/:issue/revisions/:id`, #1171) applied to the round's `design.json` (#1172): the
 * ops go through the contract's own `replayDesignOps`, so the designer agent never edits the file by hand for them
 * and an op cannot do anything the op language does not say. The revision's shape is judged by the same check the
 * console's route uses; the comments and the note come back untouched, as data for the designer to read.
 */
export function applyRevision(docText: string, revisionText: string): RevisionApplied {
  const parsedDoc = parseDesignDoc(docText);
  if (!parsedDoc.ok) {
    const { code, path, detail } = parsedDoc.reason;
    return {
      ok: false,
      detail: `the design is invalid: ${code}${path === '' ? '' : ` at ${path}`}: ${detail}`,
    };
  }
  const raw = parsedJson(revisionText);
  if (!raw.ok || !isRecord(raw.value)) {
    return { ok: false, detail: 'the revision is not a JSON object' };
  }
  const revision = raw.value;
  const input = checkDesignRevisionInput({
    round: revision['round'],
    baseSha: revision['baseSha'],
    ops: revision['ops'],
    comments: revision['comments'],
    note: revision['note'] ?? null,
  });
  if (!input.ok) {
    return { ok: false, detail: `the revision is invalid at ${input.field}: ${input.detail}` };
  }
  const { round, ops, comments, note } = input.value;
  if (round !== parsedDoc.doc.round) {
    return {
      ok: false,
      detail: `the revision is for round ${round}, the design is round ${parsedDoc.doc.round}`,
    };
  }
  const replayed = replayDesignOps(parsedDoc.doc, ops);
  const checked = checkDesignDoc(replayed.doc);
  if (!checked.ok) {
    const { code, path, detail } = checked.reason;
    return {
      ok: false,
      detail: `the revised design is invalid: ${code}${path === '' ? '' : ` at ${path}`}: ${detail}`,
    };
  }
  const words = wordsOf(revision['words'], ops.length, comments.length);
  const line = (index: number): RevisionLine => ({ index, words: words(index) });
  return {
    ok: true,
    doc: checked.doc,
    applied: replayed.applied.map(line),
    failed: replayed.failed.map(line),
    comments,
    note,
  };
}

/** The file as `tc-design apply` writes it: two-space JSON with a final newline, as the designer's own files are. */
export function designFileTextOf(doc: DesignDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
