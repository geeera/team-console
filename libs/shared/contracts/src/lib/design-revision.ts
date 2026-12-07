/**
 * Design revisions (#780 S6, #1171; addendum §3.2 and §4): the owner's edits of a live design as operations on node
 * ids, plus comments pinned to a node or a frame, against one round's `design.json` at one commit. The console sends
 * them, the api Worker re-applies them to the document at that commit and stores them, and the `ui-designer` job reads
 * them with a description in words. Pure: an op applied to a document gives a new document, never a mutated one.
 *
 * Every text here is the owner's and is read later by an agent, so it passes the document's own text rule
 * (`designTextProblemOf`) and is only ever shown as data, quoted, never interpolated into a prompt or command.
 */

import {
  checkDesignDoc,
  designTextProblemOf,
  isDesignNodeId,
  type DesignDocReason,
} from './design-check.public';
import {
  DESIGN_ALIGNS,
  DESIGN_GRID_MAX_COLUMNS,
  DESIGN_JUSTIFIES,
  DESIGN_SPACE_TOKENS,
  DESIGN_STACK_DIRS,
  DESIGN_SURFACES,
  DESIGN_TEXT_MAX,
  designChildrenOf,
  type DesignDocument,
  type DesignFrame,
  type DesignLayoutNode,
  type DesignNode,
  type DesignNodeType,
} from './design-doc';
import { designComponentSpecOf, type DesignPropValue } from './design-registry';
import { isCommitSha } from './designs';

/** Bytes of the ops' compact JSON (`design_revisions.ops` CHECKs the same bound). */
export const DESIGN_REVISION_OPS_MAX_BYTES = 64 * 1024;
/** Bytes of the comments' compact JSON (`design_revisions.comments` CHECKs the same bound). */
export const DESIGN_REVISION_COMMENTS_MAX_BYTES = 64 * 1024;
/**
 * Bytes of the words' compact JSON (`design_revisions.words`). Words quote the text before and after each change, so
 * ops within their own limit can still describe more than this; the route refuses such a revision as too large.
 */
export const DESIGN_REVISION_WORDS_MAX_BYTES = 192 * 1024;
export const DESIGN_REVISION_MAX_OPS = 500;
export const DESIGN_REVISION_MAX_COMMENTS = 50;
/** Characters of one comment, of the note and of the agent's question. */
export const DESIGN_REVISION_COMMENT_MAX = 1000;
export const DESIGN_REVISION_NOTE_MAX = 1000;
export const DESIGN_REVISION_QUESTION_MAX = 2000;
/** Bytes of a whole request body; the parts' own limits are tighter, this only bounds what is parsed at all. */
export const DESIGN_REVISION_BODY_MAX_BYTES = 192 * 1024;

const ROUND = /^v[1-9][0-9]{0,2}$/;
const COMMENT_ID = /^c[0-9]{1,4}$/;

export const DESIGN_STACK_LAYOUT_KEYS = [
  'dir',
  'gap',
  'pad',
  'align',
  'justify',
  'wrap',
  'grow',
  'surface',
] as const;
export const DESIGN_GRID_LAYOUT_KEYS = ['columns', 'gap', 'pad', 'align', 'grow', 'surface'] as const;
export type DesignLayoutKey =
  (typeof DESIGN_STACK_LAYOUT_KEYS)[number] | (typeof DESIGN_GRID_LAYOUT_KEYS)[number];
export type DesignLayoutValue = string | boolean | readonly number[];

/** One edit on one node id (addendum §3.2). `setProp` with `value: null` gives the prop back to the kit's default. */
export type DesignOp =
  | { readonly op: 'setText'; readonly id: string; readonly text: string }
  | {
      readonly op: 'setProp';
      readonly id: string;
      readonly key: string;
      readonly value: DesignPropValue | null;
    }
  | {
      readonly op: 'setLayout';
      readonly id: string;
      readonly key: DesignLayoutKey;
      readonly value: DesignLayoutValue;
    }
  /** Reorders a block among its parent's `children` (stack or grid); moving between parents is later. */
  | { readonly op: 'move'; readonly id: string; readonly index: number }
  | { readonly op: 'hide'; readonly id: string; readonly hidden: boolean }
  | { readonly op: 'delete'; readonly id: string };

export type DesignOpKind = DesignOp['op'];
export const DESIGN_OP_KINDS: readonly DesignOpKind[] = [
  'setText',
  'setProp',
  'setLayout',
  'move',
  'hide',
  'delete',
];

/** A comment pinned to a node or a frame of the round's document. `id` is the console's, unique in the revision. */
export interface DesignRevisionComment {
  readonly id: string;
  readonly target: string;
  readonly text: string;
}

/** `POST …/designs/:issue/revisions`. */
export interface DesignRevisionInput {
  readonly round: string;
  /** The commit the console read the round at; another head is 409 `design-moved`. */
  readonly baseSha: string;
  readonly ops: readonly DesignOp[];
  readonly comments: readonly DesignRevisionComment[];
  readonly note: string | null;
}

export type DesignRevisionState = 'open' | 'applied' | 'question' | 'withdrawn';
export const DESIGN_REVISION_STATES: readonly DesignRevisionState[] = [
  'open',
  'applied',
  'question',
  'withdrawn',
];

/** `POST …/revisions/:id/outcome`, the `ui-designer` job's answer: exactly one of the two. */
export type DesignRevisionOutcome =
  { readonly applied: { readonly commit: string } } | { readonly question: { readonly text: string } };

export interface DesignRevisionDto {
  readonly id: string;
  readonly issue: number;
  readonly round: string;
  readonly baseSha: string;
  readonly ops: readonly DesignOp[];
  readonly comments: readonly DesignRevisionComment[];
  readonly note: string | null;
  /** The ops and comments in English words, one line each, as stored when the revision was made (for the agent). */
  readonly words: readonly string[];
  readonly state: DesignRevisionState;
  /** The agent's commit once `applied`. */
  readonly outcomeCommit: string | null;
  /** The agent's question once `question`: its text, plain, never markup. */
  readonly outcomeText: string | null;
  /** The request comment on the issue that asked the designer; `null` until it is posted. */
  readonly requestUrl: string | null;
  readonly createdAt: string;
  readonly closedAt: string | null;
}

export interface DesignRevisionListDto {
  /** Newest first, at most `DESIGN_REVISION_LIST_MAX`. */
  readonly revisions: readonly DesignRevisionDto[];
}

export const DESIGN_REVISION_LIST_MAX = 20;

export function designRevisionsUrlOf(slug: string, issue: number): string {
  return `/api/v1/projects/${encodeURIComponent(slug)}/designs/${issue}/revisions`;
}

export function designRevisionUrlOf(slug: string, issue: number, id: string): string {
  return `${designRevisionsUrlOf(slug, issue)}/${encodeURIComponent(id)}`;
}

// ---- Input shape -------------------------------------------------------------------------------------------------

export type DesignRevisionCheck<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly field: string; readonly detail: string };

type Json = Record<string, unknown>;

class InputRefusal extends Error {
  constructor(
    readonly field: string,
    readonly detail: string,
  ) {
    super(detail);
  }
}

function refuse(field: string, detail: string): never {
  throw new InputRefusal(field, detail);
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectOf(value: unknown, field: string, keys: readonly string[]): Json {
  if (!isRecord(value)) refuse(field, 'expected an object');
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) refuse(`${field}.${key}`, 'unknown member');
  }
  return value;
}

function textOf(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') refuse(field, 'expected a string');
  if (value.trim() === '') refuse(field, 'expected non-empty text');
  const problem = designTextProblemOf(value, max);
  if (problem !== null) refuse(field, problem.detail);
  return value;
}

function idOf(value: unknown, field: string): string {
  if (!isDesignNodeId(value)) refuse(field, 'expected a node id');
  return value;
}

function layoutValueOf(value: unknown, field: string): DesignLayoutValue {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= DESIGN_GRID_MAX_COLUMNS &&
    value.every((share) => Number.isInteger(share))
  ) {
    return value as number[];
  }
  return refuse(field, 'expected a token, true or false, or grid columns');
}

function opOf(value: unknown, field: string): DesignOp {
  if (!isRecord(value)) refuse(field, 'expected an object');
  const id = (keys: readonly string[]): string => {
    objectOf(value, field, ['op', 'id', ...keys]);
    return idOf(value['id'], `${field}.id`);
  };
  switch (value['op']) {
    case 'setText':
      // Empty text is allowed: the owner may clear a line; the document's own check judges it.
      if (typeof value['text'] !== 'string') refuse(`${field}.text`, 'expected a string');
      return {
        op: 'setText',
        id: id(['text']),
        text: textOrEmpty(value['text'], `${field}.text`, DESIGN_TEXT_MAX),
      };
    case 'setProp': {
      const target = id(['key', 'value']);
      const key = value['key'];
      if (typeof key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(key))
        refuse(`${field}.key`, 'expected a prop name');
      const raw = value['value'];
      if (raw !== null && typeof raw !== 'string' && typeof raw !== 'boolean' && typeof raw !== 'number') {
        refuse(`${field}.value`, 'expected text, a number, true, false or null');
      }
      const prop = typeof raw === 'string' ? textOrEmpty(raw, `${field}.value`, DESIGN_TEXT_MAX) : raw;
      return { op: 'setProp', id: target, key, value: prop };
    }
    case 'setLayout': {
      const target = id(['key', 'value']);
      const key = value['key'];
      if (
        typeof key !== 'string' ||
        !([...DESIGN_STACK_LAYOUT_KEYS, ...DESIGN_GRID_LAYOUT_KEYS] as readonly string[]).includes(key)
      ) {
        refuse(`${field}.key`, 'expected a layout member');
      }
      return {
        op: 'setLayout',
        id: target,
        key: key as DesignLayoutKey,
        value: layoutValueOf(value['value'], `${field}.value`),
      };
    }
    case 'move': {
      const target = id(['index']);
      const index = value['index'];
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 4000) {
        refuse(`${field}.index`, 'expected a position');
      }
      return { op: 'move', id: target, index };
    }
    case 'hide': {
      const target = id(['hidden']);
      if (typeof value['hidden'] !== 'boolean') refuse(`${field}.hidden`, 'expected true or false');
      return { op: 'hide', id: target, hidden: value['hidden'] };
    }
    case 'delete':
      return { op: 'delete', id: id([]) };
    default:
      return refuse(`${field}.op`, `expected one of ${DESIGN_OP_KINDS.join(', ')}`);
  }
}

function textOrEmpty(value: string, field: string, max: number): string {
  const problem = designTextProblemOf(value, max);
  if (problem !== null) refuse(field, problem.detail);
  return value;
}

function commentOf(value: unknown, field: string): DesignRevisionComment {
  const comment = objectOf(value, field, ['id', 'target', 'text']);
  const id = comment['id'];
  if (typeof id !== 'string' || !COMMENT_ID.test(id))
    refuse(`${field}.id`, 'expected a comment id such as c1');
  return {
    id,
    target: idOf(comment['target'], `${field}.target`),
    text: textOf(comment['text'], `${field}.text`, DESIGN_REVISION_COMMENT_MAX),
  };
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

function guarded<T>(read: () => T): DesignRevisionCheck<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    if (error instanceof InputRefusal) return { ok: false, field: error.field, detail: error.detail };
    throw error;
  }
}

/**
 * The body of `POST …/revisions`, or the first member that is wrong. Shape and limits only: whether the ops fit the
 * round's document is `applyDesignOps`'s, and secrets are the route's (`findSecretInText` on `designRevisionTextsOf`).
 */
export function checkDesignRevisionInput(value: unknown): DesignRevisionCheck<DesignRevisionInput> {
  return guarded(() => {
    const body = objectOf(value, 'body', ['round', 'baseSha', 'ops', 'comments', 'note']);
    const round = body['round'];
    if (typeof round !== 'string' || !ROUND.test(round)) refuse('round', 'expected a round such as v1');
    const baseSha = body['baseSha'];
    if (!isCommitSha(baseSha)) refuse('baseSha', 'expected a commit sha');
    const rawOps = body['ops'];
    if (!Array.isArray(rawOps) || rawOps.length > DESIGN_REVISION_MAX_OPS) {
      refuse('ops', `expected at most ${DESIGN_REVISION_MAX_OPS} ops`);
    }
    const rawComments = body['comments'];
    if (!Array.isArray(rawComments) || rawComments.length > DESIGN_REVISION_MAX_COMMENTS) {
      refuse('comments', `expected at most ${DESIGN_REVISION_MAX_COMMENTS} comments`);
    }
    const ops = rawOps.map((op, index) => opOf(op, `ops[${index}]`));
    const comments = rawComments.map((comment, index) => commentOf(comment, `comments[${index}]`));
    if (ops.length === 0 && comments.length === 0)
      refuse('ops', 'a revision has at least one change or comment');
    if (new Set(comments.map((comment) => comment.id)).size !== comments.length) {
      refuse('comments', 'a comment id is used twice');
    }
    if (utf8Bytes(JSON.stringify(ops)) > DESIGN_REVISION_OPS_MAX_BYTES) {
      refuse('ops', `larger than ${DESIGN_REVISION_OPS_MAX_BYTES} bytes`);
    }
    if (utf8Bytes(JSON.stringify(comments)) > DESIGN_REVISION_COMMENTS_MAX_BYTES) {
      refuse('comments', `larger than ${DESIGN_REVISION_COMMENTS_MAX_BYTES} bytes`);
    }
    const rawNote = body['note'];
    const note =
      rawNote === undefined || rawNote === null || (typeof rawNote === 'string' && rawNote.trim() === '')
        ? null
        : textOf(rawNote, 'note', DESIGN_REVISION_NOTE_MAX);
    return { round, baseSha, ops, comments, note };
  });
}

/** The job's answer, or the first member that is wrong. */
export function checkDesignRevisionOutcome(value: unknown): DesignRevisionCheck<DesignRevisionOutcome> {
  return guarded(() => {
    const body = objectOf(value, 'body', ['applied', 'question']);
    if (Object.keys(body).length !== 1) refuse('body', 'expected exactly one of applied and question');
    if (Object.hasOwn(body, 'applied')) {
      const applied = objectOf(body['applied'], 'applied', ['commit']);
      if (!isCommitSha(applied['commit'])) refuse('applied.commit', 'expected a commit sha');
      return { applied: { commit: applied['commit'] } };
    }
    const question = objectOf(body['question'], 'question', ['text']);
    return { question: { text: textOf(question['text'], 'question.text', DESIGN_REVISION_QUESTION_MAX) } };
  });
}

/** Every owner-typed text of a revision by field, for the route's secret check. */
export function designRevisionTextsOf(input: DesignRevisionInput): Record<string, string> {
  const texts: Record<string, string> = {};
  input.ops.forEach((op, index) => {
    if (op.op === 'setText') texts[`ops[${index}].text`] = op.text;
    if (op.op === 'setProp' && typeof op.value === 'string') texts[`ops[${index}].value`] = op.value;
  });
  input.comments.forEach((comment, index) => {
    texts[`comments[${index}].text`] = comment.text;
  });
  if (input.note !== null) texts['note'] = input.note;
  return texts;
}

// ---- Applying ops ------------------------------------------------------------------------------------------------

/** A block as the words name it: its type, its component, its layer name and its main text (cut short). */
export interface DesignNodeRef {
  readonly id: string;
  readonly type: DesignNodeType;
  readonly component: string | null;
  readonly name: string | null;
  readonly text: string | null;
}

/** What one op did, for words in any language (the console's catalogues, `describeDesignFact` in English). */
export type DesignOpFact =
  | { readonly op: 'setText'; readonly node: DesignNodeRef; readonly before: string; readonly after: string }
  | {
      readonly op: 'setProp';
      readonly node: DesignNodeRef;
      readonly key: string;
      readonly before: DesignPropValue | null;
      readonly after: DesignPropValue | null;
    }
  | {
      readonly op: 'setLayout';
      readonly node: DesignNodeRef;
      readonly key: DesignLayoutKey;
      readonly before: string;
      readonly after: string;
    }
  | {
      readonly op: 'move';
      readonly node: DesignNodeRef;
      readonly parent: DesignNodeRef;
      /** 1-based, as the owner counts. */
      readonly from: number;
      readonly to: number;
      readonly count: number;
    }
  | { readonly op: 'hide'; readonly node: DesignNodeRef; readonly hidden: boolean }
  | { readonly op: 'delete'; readonly node: DesignNodeRef };

export type DesignOpsResult =
  | { readonly ok: true; readonly doc: DesignDocument; readonly facts: readonly DesignOpFact[] }
  /** `index` is the op that does not fit; `null` when every op fit but the result fails the document check. */
  | {
      readonly ok: false;
      readonly index: number | null;
      readonly detail: string;
      readonly reason?: DesignDocReason;
    };

const REF_TEXT_MAX = 40;

function shortText(text: string): string {
  const points = [...text.replace(/\s+/g, ' ').trim()];
  return points.length > REF_TEXT_MAX ? `${points.slice(0, REF_TEXT_MAX - 1).join('')}…` : points.join('');
}

const MAIN_PROPS = ['label', 'title', 'name', 'text', 'value'];

export function designNodeRefOf(node: DesignNode): DesignNodeRef {
  let text: string | null = null;
  if (node.type === 'text') text = node.text;
  else if (node.type === 'slot') text = node.label;
  else if (node.type === 'component') {
    const main = MAIN_PROPS.map((key) => node.props[key]).find(
      (value) => typeof value === 'string' && value !== '',
    );
    text = typeof main === 'string' ? main : null;
  }
  return {
    id: node.id,
    type: node.type,
    component: node.type === 'component' ? node.component : null,
    name: node.name ?? null,
    text: text === null || text.trim() === '' ? null : shortText(text),
  };
}

/** A node with where it sits: its frame, its parent (`null` for a frame root) and its index in `children`. */
export interface DesignNodePlace {
  readonly frame: DesignFrame;
  readonly node: DesignNode;
  readonly parent: DesignNode | null;
  /** Index in the parent's `children`; `null` when the node fills a component slot or is a root. */
  readonly index: number | null;
}

/** Every node of the document in layer order, with its place. Ids are unique in a checked document. */
export function designNodePlacesOf(doc: DesignDocument): Map<string, DesignNodePlace> {
  const places = new Map<string, DesignNodePlace>();
  const walk = (frame: DesignFrame, node: DesignNode, parent: DesignNode | null): void => {
    const siblings = parent === null ? null : ownChildrenOf(parent);
    const index = siblings === null ? -1 : siblings.indexOf(node);
    places.set(node.id, { frame, node, parent, index: index === -1 ? null : index });
    for (const child of designChildrenOf(node)) walk(frame, child, node);
  };
  for (const frame of doc.frames) walk(frame, frame.root, null);
  return places;
}

function ownChildrenOf(node: DesignNode): readonly DesignNode[] | null {
  if (node.type === 'stack' || node.type === 'grid') return node.children;
  if (node.type === 'component') return node.children ?? null;
  return null;
}

/** The document with node `id` replaced by `change(node)`, or removed when it answers `null`. */
function mapNode(
  doc: DesignDocument,
  id: string,
  change: (node: DesignNode) => DesignNode | null,
): DesignDocument {
  const map = (node: DesignNode): DesignNode | null => {
    if (node.id === id) return change(node);
    switch (node.type) {
      case 'stack':
      case 'grid': {
        const children = mapList(node.children, map);
        return children === node.children ? node : { ...node, children };
      }
      case 'component': {
        const children = node.children === undefined ? undefined : mapList(node.children, map);
        let slots = node.slots;
        if (slots !== undefined) {
          const next: Record<string, readonly DesignNode[]> = {};
          let changed = false;
          for (const [name, list] of Object.entries(slots)) {
            next[name] = mapList(list, map);
            changed ||= next[name] !== list;
          }
          if (changed) slots = next;
        }
        if (children === node.children && slots === node.slots) return node;
        return {
          ...node,
          ...(children === undefined ? {} : { children }),
          ...(slots === undefined ? {} : { slots }),
        };
      }
      case 'text':
      case 'slot':
        return node;
    }
  };
  let changed = false;
  const frames = doc.frames.map((frame) => {
    const root = map(frame.root);
    if (root === frame.root) return frame;
    changed = true;
    // A root is never removed or retyped here: `applyOp` refuses delete on a root before this runs.
    return { ...frame, root: root as DesignLayoutNode };
  });
  return changed ? { ...doc, frames } : doc;
}

function mapList(
  list: readonly DesignNode[],
  map: (node: DesignNode) => DesignNode | null,
): readonly DesignNode[] {
  let changed = false;
  const next: DesignNode[] = [];
  for (const child of list) {
    const mapped = map(child);
    if (mapped !== child) changed = true;
    if (mapped !== null) next.push(mapped);
  }
  return changed ? next : list;
}

function layoutWord(value: DesignLayoutValue | undefined): string {
  if (value === undefined) return '—';
  return Array.isArray(value) ? value.join(':') : String(value);
}

const LAYOUT_ENUMS: Readonly<Partial<Record<DesignLayoutKey, readonly string[]>>> = {
  dir: DESIGN_STACK_DIRS,
  gap: DESIGN_SPACE_TOKENS,
  pad: DESIGN_SPACE_TOKENS,
  align: DESIGN_ALIGNS,
  justify: DESIGN_JUSTIFIES,
  surface: DESIGN_SURFACES,
};

class OpRefusal extends Error {}

function refuseOp(detail: string): never {
  throw new OpRefusal(detail);
}

/** One op on the document, or an `OpRefusal` saying why it does not fit. */
function applyOp(doc: DesignDocument, op: DesignOp): { doc: DesignDocument; fact: DesignOpFact } {
  const place = designNodePlacesOf(doc).get(op.id) ?? refuseOp(`no block ${op.id} in the round`);
  const { node, parent } = place;
  const ref = designNodeRefOf(node);
  switch (op.op) {
    case 'setText': {
      if (node.type !== 'text') refuseOp(`${op.id} is not a text block`);
      if (node.text === op.text) refuseOp(`${op.id} already says that`);
      return {
        doc: mapNode(doc, op.id, (n) => ({ ...n, text: op.text, draft: true }) as DesignNode),
        fact: { op: 'setText', node: ref, before: node.text, after: op.text },
      };
    }
    case 'setProp': {
      if (node.type !== 'component') refuseOp(`${op.id} is not a component`);
      const spec = designComponentSpecOf(node.component);
      if (!Object.hasOwn(spec.props, op.key)) refuseOp(`${node.component} has no prop ${op.key}`);
      const before = Object.hasOwn(node.props, op.key) ? (node.props[op.key] ?? null) : null;
      if (before === op.value) refuseOp(`${op.id} already has that ${op.key}`);
      const props: Record<string, DesignPropValue> = { ...node.props };
      if (op.value === null) delete props[op.key];
      else props[op.key] = op.value;
      return {
        doc: mapNode(doc, op.id, (n) => ({ ...n, props }) as DesignNode),
        fact: { op: 'setProp', node: ref, key: op.key, before, after: op.value },
      };
    }
    case 'setLayout': {
      if (node.type !== 'stack' && node.type !== 'grid') refuseOp(`${op.id} is not a stack or a grid`);
      const keys: readonly string[] =
        node.type === 'stack' ? DESIGN_STACK_LAYOUT_KEYS : DESIGN_GRID_LAYOUT_KEYS;
      if (!keys.includes(op.key)) refuseOp(`a ${node.type} has no layout ${op.key}`);
      const options = LAYOUT_ENUMS[op.key];
      if (options !== undefined && (typeof op.value !== 'string' || !options.includes(op.value))) {
        refuseOp(`${op.key}: expected one of ${options.join(', ')}`);
      }
      if ((op.key === 'wrap' || op.key === 'grow') && typeof op.value !== 'boolean') {
        refuseOp(`${op.key}: expected true or false`);
      }
      if (op.key === 'columns' && !Array.isArray(op.value)) refuseOp('columns: expected fr shares');
      const layout = node.layout as unknown as Record<string, DesignLayoutValue>;
      const before = layout[op.key];
      if (layoutWord(before) === layoutWord(op.value)) refuseOp(`${op.id} already has that ${op.key}`);
      return {
        doc: mapNode(
          doc,
          op.id,
          (n) => ({ ...n, layout: { ...layout, [op.key]: op.value } }) as unknown as DesignNode,
        ),
        fact: {
          op: 'setLayout',
          node: ref,
          key: op.key,
          before: layoutWord(before),
          after: layoutWord(op.value),
        },
      };
    }
    case 'move': {
      if (parent === null) refuseOp(`${op.id} is a frame root`);
      const siblings = place.index === null ? null : ownChildrenOf(parent);
      if (siblings === null || place.index === null) refuseOp(`${op.id} fills a slot and keeps its place`);
      if (op.index >= siblings.length) refuseOp(`${op.id} has ${siblings.length} places`);
      if (op.index === place.index) refuseOp(`${op.id} is already there`);
      const list = [...siblings];
      list.splice(place.index, 1);
      list.splice(op.index, 0, node);
      return {
        doc: mapNode(doc, parent.id, (n) => ({ ...n, children: list }) as DesignNode),
        fact: {
          op: 'move',
          node: ref,
          parent: designNodeRefOf(parent),
          from: place.index + 1,
          to: op.index + 1,
          count: siblings.length,
        },
      };
    }
    case 'hide': {
      if (parent === null) refuseOp(`${op.id} is a frame root`);
      if ((node.hidden === true) === op.hidden)
        refuseOp(`${op.id} is already ${op.hidden ? 'hidden' : 'shown'}`);
      return {
        doc: mapNode(doc, op.id, (n) => {
          // `hidden: false` is the default: it is dropped rather than written.
          const { hidden: _hidden, ...rest } = n;
          return (op.hidden ? { ...rest, hidden: true } : rest) as DesignNode;
        }),
        fact: { op: 'hide', node: ref, hidden: op.hidden },
      };
    }
    case 'delete': {
      if (parent === null) refuseOp(`${op.id} is a frame root`);
      return { doc: mapNode(doc, op.id, () => null), fact: { op: 'delete', node: ref } };
    }
  }
}

/**
 * The ops applied in order to a checked document, with what each did. The first op that does not fit stops it (an
 * unknown node, the wrong kind of block, an unknown prop or layout member, a no-op); the result must then pass
 * `checkDesignDoc` as a whole, which judges every new value against the registry and the tokens.
 */
export function applyDesignOps(doc: DesignDocument, ops: readonly DesignOp[]): DesignOpsResult {
  let current = doc;
  const facts: DesignOpFact[] = [];
  for (const [index, op] of ops.entries()) {
    try {
      const step = applyOp(current, op);
      current = step.doc;
      facts.push(step.fact);
    } catch (error) {
      if (error instanceof OpRefusal) return { ok: false, index, detail: error.message };
      throw error;
    }
  }
  const checked = checkDesignDoc(current);
  if (!checked.ok) {
    return {
      ok: false,
      index: null,
      detail: `${checked.reason.path}: ${checked.reason.detail}`,
      reason: checked.reason,
    };
  }
  return { ok: true, doc: checked.doc, facts };
}

/**
 * The ops that still fit a newer document (addendum §6 L8: «Дизайн обновился · N правок не применились»): each op is
 * tried in order and skipped when it no longer fits, never silently dropped — `failed` lists the skipped indexes.
 */
export function replayDesignOps(
  doc: DesignDocument,
  ops: readonly DesignOp[],
): { readonly doc: DesignDocument; readonly applied: readonly number[]; readonly failed: readonly number[] } {
  let current = doc;
  const applied: number[] = [];
  const failed: number[] = [];
  for (const [index, op] of ops.entries()) {
    try {
      current = applyOp(current, op).doc;
      applied.push(index);
    } catch (error) {
      if (!(error instanceof OpRefusal)) throw error;
      failed.push(index);
    }
  }
  return { doc: current, applied, failed };
}

/** Whether `target` names a frame or a node of the document (a comment's pin). */
export function isDesignTarget(doc: DesignDocument, target: string): boolean {
  return doc.frames.some((frame) => frame.id === target) || designNodePlacesOf(doc).has(target);
}

// ---- Words for the agent -----------------------------------------------------------------------------------------

/**
 * Owner text inside a line of words: one line, quoted. Line breaks become spaces so a typed text never starts a line
 * of its own (an owner command, a marker) wherever the words are shown.
 */
export function quotedDesignText(text: string): string {
  const line = text.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  return `“${line}”`;
}

function refWords(ref: DesignNodeRef): string {
  const kind = ref.type === 'component' ? (ref.component ?? 'component') : ref.type;
  const label = ref.name ?? (ref.text === null ? null : quotedDesignText(ref.text));
  return label === null ? `${kind} ${ref.id}` : `${kind} ${label} (${ref.id})`;
}

function propWord(value: DesignPropValue | null): string {
  if (value === null) return 'default';
  return typeof value === 'string' ? quotedDesignText(shortText(value)) : String(value);
}

/** One fact in English: the line the `ui-designer` job reads first (addendum §4 step 3). */
export function describeDesignFact(fact: DesignOpFact): string {
  const who = refWords(fact.node);
  switch (fact.op) {
    case 'setText':
      return `Text ${fact.node.id}: ${quotedDesignText(fact.before)} → ${quotedDesignText(fact.after)} (draft)`;
    case 'setProp':
      return `${who}: ${fact.key} ${propWord(fact.before)} → ${propWord(fact.after)}`;
    case 'setLayout':
      return `${who}: layout ${fact.key} ${fact.before} → ${fact.after}`;
    case 'move':
      return `Order in ${refWords(fact.parent)}: ${who} from ${fact.from} to ${fact.to} of ${fact.count}`;
    case 'hide':
      return `${who}: ${fact.hidden ? 'hidden' : 'shown again'}`;
    case 'delete':
      return `${who}: deleted`;
  }
}

/** The revision in English words: one line per op, then one per comment with what it is pinned to. */
export function designRevisionWordsOf(
  doc: DesignDocument,
  facts: readonly DesignOpFact[],
  comments: readonly DesignRevisionComment[],
): string[] {
  const places = designNodePlacesOf(doc);
  const pinned = (target: string): string => {
    const frame = doc.frames.find((item) => item.id === target);
    if (frame !== undefined) return `frame ${quotedDesignText(shortText(frame.name))} (${frame.id})`;
    const place = places.get(target);
    return place === undefined ? target : refWords(designNodeRefOf(place.node));
  };
  return [
    ...facts.map(describeDesignFact),
    ...comments.map((comment) => `Comment on ${pinned(comment.target)}: ${quotedDesignText(comment.text)}`),
  ];
}
