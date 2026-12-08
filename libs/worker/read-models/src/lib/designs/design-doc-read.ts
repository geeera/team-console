import {
  DESIGN_DOC_MAX_BYTES,
  parseDesignDoc,
  type DesignDocInvalidDto,
  type DesignDocDto,
  type DesignDocReason,
  type DesignDocument,
} from '@shared/contracts';
import { DESIGN_ROOT, type TreeEntry } from './design-files';

/**
 * Design rounds and live documents (#780 S4): a round is a `vN/` folder directly inside the feature's `N-slug`
 * folder, and its live document is `design.json` directly inside that round. Everything else of the feature (older
 * screenshot designs) belongs to the unnamed round, `null`. Pure: the Worker reads the tree and the blobs.
 */

export const DESIGN_DOC_FILE = 'design.json';

const ROUND_SEGMENT = /^v([1-9][0-9]{0,2})$/;

export type DesignDocRead =
  | {
      readonly kind: 'valid';
      readonly round: string;
      readonly path: string;
      readonly document: DesignDocument;
    }
  | {
      readonly kind: 'invalid';
      readonly round: string;
      readonly path: string;
      readonly reason: DesignDocReason;
    };

export interface LiveDocEntry {
  readonly round: string;
  readonly entry: TreeEntry;
}

/** The round number of `v3` (3); `0` for the unnamed round, so it sorts first. */
export function roundNumberOf(round: string | null): number {
  const match = round === null ? null : ROUND_SEGMENT.exec(round);
  return match === null ? 0 : Number(match[1]);
}

function segmentsAfterFeature(path: string, issue: number): readonly string[] | null {
  if (!path.startsWith(DESIGN_ROOT)) {
    return null;
  }
  const segments = path.slice(DESIGN_ROOT.length).split('/');
  const at = segments.findIndex((segment) => segment.startsWith(`${issue}-`));
  return at === -1 ? null : segments.slice(at + 1);
}

/** `…/781-graph/v2/mac-01.png` → `v2`; a file directly in the feature folder, or any other folder, → `null`. */
export function roundOfPath(path: string, issue: number): string | null {
  const rest = segmentsAfterFeature(path, issue);
  // A round needs a file inside it: `781-graph/v2` as a file name is not a round.
  const first = rest !== null && rest.length >= 2 ? rest[0] : undefined;
  return first !== undefined && ROUND_SEGMENT.test(first) ? first : null;
}

/** The `design.json` files of a feature's files, one per round, oldest round first. */
export function liveDocEntriesOf(files: readonly TreeEntry[], issue: number): LiveDocEntry[] {
  const docs: LiveDocEntry[] = [];
  for (const entry of files) {
    const rest = segmentsAfterFeature(entry.path, issue);
    const round = rest?.[0];
    if (
      rest?.length === 2 &&
      rest[1] === DESIGN_DOC_FILE &&
      round !== undefined &&
      ROUND_SEGMENT.test(round)
    ) {
      docs.push({ round, entry });
    }
  }
  return docs.sort((a, b) => roundNumberOf(a.round) - roundNumberOf(b.round));
}

/** The refusal of a document over `DESIGN_DOC_MAX_BYTES`, by the tree's size or by the stream. */
export function docTooLarge(doc: LiveDocEntry): DesignDocRead {
  return {
    kind: 'invalid',
    round: doc.round,
    path: doc.entry.path,
    reason: { code: 'too-large', path: '', detail: `over ${DESIGN_DOC_MAX_BYTES} bytes` },
  };
}

/** Refused before a byte is read when the tree says the file is over the cap; `null` when it may be read. */
export function tooLargeDocRead(doc: LiveDocEntry): DesignDocRead | null {
  return doc.entry.size > DESIGN_DOC_MAX_BYTES ? docTooLarge(doc) : null;
}

/** The manifest's two members for a read document: the document, or why it was refused; both `null` for none. */
export function manifestDocOf(read: DesignDocRead | null): {
  readonly doc: DesignDocDto | null;
  readonly docInvalid: DesignDocInvalidDto | null;
} {
  if (read === null) {
    return { doc: null, docInvalid: null };
  }
  return read.kind === 'valid'
    ? { doc: { round: read.round, path: read.path, document: read.document }, docInvalid: null }
    : { doc: null, docInvalid: { round: read.round, path: read.path, reason: read.reason } };
}

/**
 * The document of `doc` from its text: `parseDesignDoc` (size cap first, then the one check), and the document must
 * name the issue and the round its folder does, so a file copied from another feature is never shown as this one's.
 */
export function designDocReadOf(text: string, issue: number, doc: LiveDocEntry): DesignDocRead {
  const base = { round: doc.round, path: doc.entry.path };
  const checked = parseDesignDoc(text);
  if (!checked.ok) {
    return { kind: 'invalid', ...base, reason: checked.reason };
  }
  if (checked.doc.issue !== issue) {
    return {
      kind: 'invalid',
      ...base,
      reason: { code: 'shape', path: 'issue', detail: `names #${checked.doc.issue}, the folder #${issue}` },
    };
  }
  if (checked.doc.round !== doc.round) {
    return {
      kind: 'invalid',
      ...base,
      reason: { code: 'shape', path: 'round', detail: `names ${checked.doc.round}, the folder ${doc.round}` },
    };
  }
  return { kind: 'valid', ...base, document: checked.doc };
}
