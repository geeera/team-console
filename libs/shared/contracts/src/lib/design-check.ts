/**
 * The one gate for `tc-design/v1` (#780): the same pure check runs in `tools/tc-design check` (CI, the designer
 * agent), in the api Worker at the PR head and in the console. A document passes whole or fails with one reason.
 */

import {
  DESIGN_ALIGNS,
  DESIGN_CUSTOM_SIZE_LIMITS,
  DESIGN_DEVICES,
  DESIGN_DOC_MAX_BYTES,
  DESIGN_DOC_MAX_DEPTH,
  DESIGN_DOC_MAX_FRAMES,
  DESIGN_DOC_MAX_NODES,
  DESIGN_DOC_SCHEMA,
  DESIGN_GRID_MAX_COLUMNS,
  DESIGN_JUSTIFIES,
  DESIGN_LABEL_MAX,
  DESIGN_SPACE_TOKENS,
  DESIGN_STACK_DIRS,
  DESIGN_SURFACES,
  DESIGN_TEXT_COLORS,
  DESIGN_TEXT_MAX,
  DESIGN_TEXT_STYLES,
  DESIGN_THEMES,
  type DesignDocument,
} from './design-doc';
import { designComponentSpecOf, isDesignComponentName, type DesignPropSpec } from './design-registry';

export const DESIGN_DOC_REASON_CODES = [
  'too-large',
  'not-json',
  'schema',
  'shape',
  'unsafe-text',
  'unknown-component',
  'unknown-prop',
  'unknown-slot',
  'bad-prop',
  'unknown-token',
  'children-not-allowed',
  'too-many-nodes',
  'too-deep',
  'duplicate-id',
  'unknown-variant',
] as const;
export type DesignDocReasonCode = (typeof DESIGN_DOC_REASON_CODES)[number];

export interface DesignDocReason {
  readonly code: DesignDocReasonCode;
  /** Where, as `frames[0].root.children[2].props.tone`; `''` for the document itself. */
  readonly path: string;
  /** English, for logs and the CLI; the console words its own copy from `code` and `value`. */
  readonly detail: string;
  /** The offending name (a component, prop or token), when there is one. Plain text, cut to `DESIGN_LABEL_MAX`. */
  readonly value?: string;
}

export type DesignDocCheck =
  | { readonly ok: true; readonly doc: DesignDocument }
  | { readonly ok: false; readonly reason: DesignDocReason };

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROUND = /^v[1-9][0-9]{0,2}$/;
// C0 controls but tab and newline, DEL, C1 controls: text is shown as typed, so nothing that steers a terminal or log.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

// Text is drawn by interpolation, so markup could not run; a document carrying it is still refused (#1166), because
// the same text reaches the agent, the screenshots and the code a design becomes.
// Every test is linear in the text (no two unbounded runs can split the same characters): a 2,000-character text
// is checked in microseconds, and the spec times each one on its worst inputs. A heuristic, not a sanitiser: readers
// still render text by interpolation only.
export const UNSAFE_TEXT: readonly { readonly what: string; readonly test: (text: string) => boolean }[] = [
  { what: 'HTML or a script', test: (text) => /<\/?[A-Za-z!?][^<>]*>/.test(text) },
  {
    what: 'a script URL',
    test: (text) => /(?:javascript|vbscript):|data:[a-z]+\/[a-z0-9.+-]+/i.test(text),
  },
  { what: 'a URL that is not https:', test: hasNonHttpsUrl },
  {
    what: 'CSS',
    test: (text) => /\burl\s*\(|\bexpression\s*\(|@import\b|\{[^{}:]*:[^{};]*;[^{}]*\}/i.test(text),
  },
];

const SCHEME_CHAR = /[A-Za-z0-9+.\-_]/;

/** Any `scheme://` whose scheme run is not exactly `https` (`_http://`, `1http://` and `xhttps://` included). */
function hasNonHttpsUrl(text: string): boolean {
  for (let end = text.indexOf('://'); end !== -1; end = text.indexOf('://', end + 3)) {
    let start = end;
    while (start > 0 && SCHEME_CHAR.test(text.charAt(start - 1))) start -= 1;
    if (text.slice(start, end).toLowerCase() !== 'https') return true;
  }
  return false;
}

const DOC_KEYS = ['schema', 'issue', 'round', 'title', 'picked', 'frames'];
const FRAME_KEYS = ['id', 'name', 'state', 'device', 'themes', 'variant', 'root'];
const BASE_KEYS = ['id', 'type', 'name', 'hidden'];
const STACK_LAYOUT_KEYS = ['dir', 'gap', 'pad', 'align', 'justify', 'wrap', 'grow', 'surface'];
const GRID_LAYOUT_KEYS = ['columns', 'gap', 'pad', 'align', 'grow', 'surface'];

class Refusal extends Error {
  constructor(readonly reason: DesignDocReason) {
    super(reason.detail);
  }
}

function fail(code: DesignDocReasonCode, path: string, detail: string, value?: string): never {
  const shown = value === undefined ? {} : { value: value.slice(0, DESIGN_LABEL_MAX) };
  throw new Refusal({ code, path, detail, ...shown });
}

const at = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`;

type Json = Record<string, unknown>;

function objectAt(value: unknown, path: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('shape', path, 'expected an object');
  }
  return value as Json;
}

function arrayAt(value: unknown, path: string, min: number, max: number): readonly unknown[] {
  if (!Array.isArray(value)) fail('shape', path, 'expected an array');
  if (value.length < min || value.length > max) fail('shape', path, `expected ${min}–${max} items`);
  // JSON has no holes, and `forEach` would skip one unchecked.
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) fail('shape', at(path, index), 'missing item');
  }
  return value;
}

function onlyKeys(object: Json, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail('shape', at(path, key), 'unknown member', key);
  }
}

/** Whether `value` is a node or frame id a document may carry. */
export function isDesignNodeId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

/**
 * Why `value` is not text a document may carry (≤ `max` code points, no control characters, nothing `UNSAFE_TEXT`
 * finds), or `null`. Revision ops and comments (#1171) are judged by the same rule as the document itself.
 */
export function designTextProblemOf(
  value: string,
  max: number,
): { readonly code: 'shape' | 'unsafe-text'; readonly detail: string } | null {
  // Code points, not UTF-16 units.
  if (value.length > max && [...value].length > max)
    return { code: 'shape', detail: `longer than ${max} characters` };
  if (CONTROL.test(value)) return { code: 'shape', detail: 'control characters are not allowed' };
  const unsafe = UNSAFE_TEXT.find(({ test }) => test(value));
  return unsafe === undefined ? null : { code: 'unsafe-text', detail: `text carries ${unsafe.what}` };
}

function textAt(value: unknown, path: string, max: number, allowEmpty: boolean): string {
  if (typeof value !== 'string') fail('shape', path, 'expected a string');
  if (!allowEmpty && value.trim() === '') fail('shape', path, 'expected non-empty text');
  const problem = designTextProblemOf(value, max);
  if (problem !== null) fail(problem.code, path, problem.detail);
  return value;
}

function patternAt(value: unknown, path: string, pattern: RegExp, what: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) fail('shape', path, `expected ${what}`);
  return value;
}

function boolAt(value: unknown, path: string): void {
  if (typeof value !== 'boolean') fail('shape', path, 'expected true or false');
}

function optionalBoolAt(object: Json, key: string, path: string): void {
  if (Object.hasOwn(object, key)) boolAt(object[key], at(path, key));
}

function oneOf(value: unknown, list: readonly string[], path: string, code: DesignDocReasonCode): void {
  if (typeof value !== 'string' || !list.includes(value)) {
    fail(code, path, `expected one of ${list.join(', ')}`, typeof value === 'string' ? value : undefined);
  }
}

function integerIn(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail('shape', path, `expected an integer ${min}–${max}`);
  }
  return value;
}

/** Walk state: node count and ids across the whole document. */
interface Walk {
  nodes: number;
  readonly ids: Set<string>;
}

function claimId(object: Json, path: string, walk: Walk): void {
  const id = patternAt(object['id'], at(path, 'id'), ID, 'an id of letters, digits, - and _ (≤ 64)');
  if (walk.ids.has(id)) fail('duplicate-id', at(path, 'id'), 'id is used twice in the document', id);
  walk.ids.add(id);
}

function checkSurfaceAndSpacing(layout: Json, path: string): void {
  oneOf(layout['gap'], DESIGN_SPACE_TOKENS, at(path, 'gap'), 'unknown-token');
  oneOf(layout['pad'], DESIGN_SPACE_TOKENS, at(path, 'pad'), 'unknown-token');
  oneOf(layout['align'], DESIGN_ALIGNS, at(path, 'align'), 'shape');
  boolAt(layout['grow'], at(path, 'grow'));
  oneOf(layout['surface'], DESIGN_SURFACES, at(path, 'surface'), 'unknown-token');
}

function checkStackLayout(value: unknown, path: string): void {
  const layout = objectAt(value, path);
  onlyKeys(layout, STACK_LAYOUT_KEYS, path);
  oneOf(layout['dir'], DESIGN_STACK_DIRS, at(path, 'dir'), 'shape');
  oneOf(layout['justify'], DESIGN_JUSTIFIES, at(path, 'justify'), 'shape');
  boolAt(layout['wrap'], at(path, 'wrap'));
  checkSurfaceAndSpacing(layout, path);
}

function checkGridLayout(value: unknown, path: string): void {
  const layout = objectAt(value, path);
  onlyKeys(layout, GRID_LAYOUT_KEYS, path);
  const columns = arrayAt(layout['columns'], at(path, 'columns'), 1, DESIGN_GRID_MAX_COLUMNS);
  columns.forEach((share, index) =>
    integerIn(share, 1, DESIGN_GRID_MAX_COLUMNS, at(at(path, 'columns'), index)),
  );
  checkSurfaceAndSpacing(layout, path);
}

function checkProp(spec: DesignPropSpec, value: unknown, path: string, key: string): void {
  const bad = (expected: string): never => fail('bad-prop', path, `${key}: expected ${expected}`, key);
  switch (spec.kind) {
    case 'text':
      if (typeof value !== 'string') bad('text');
      textAt(value, path, spec.maxLength ?? DESIGN_LABEL_MAX, true);
      return;
    case 'enum':
      if (typeof value !== 'string' || !spec.options.includes(value))
        bad(`one of ${spec.options.join(', ')}`);
      return;
    case 'bool':
      if (typeof value !== 'boolean') bad('true or false');
      return;
    case 'number':
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (spec.integer && !Number.isInteger(value)) ||
        value < spec.min ||
        value > spec.max
      ) {
        bad(`${spec.integer ? 'an integer' : 'a number'} ${spec.min}–${spec.max}`);
      }
      return;
  }
}

function checkChildren(value: unknown, path: string, depth: number, walk: Walk): void {
  if (Array.isArray(value) && value.length > DESIGN_DOC_MAX_NODES) {
    fail('too-many-nodes', path, `more than ${DESIGN_DOC_MAX_NODES} nodes`);
  }
  const children = arrayAt(value, path, 0, DESIGN_DOC_MAX_NODES);
  children.forEach((child, index) => checkNode(child, at(path, index), depth + 1, walk));
}

function checkNode(value: unknown, path: string, depth: number, walk: Walk): void {
  if (depth > DESIGN_DOC_MAX_DEPTH) fail('too-deep', path, `nested deeper than ${DESIGN_DOC_MAX_DEPTH}`);
  walk.nodes += 1;
  if (walk.nodes > DESIGN_DOC_MAX_NODES)
    fail('too-many-nodes', path, `more than ${DESIGN_DOC_MAX_NODES} nodes`);

  const node = objectAt(value, path);
  claimId(node, path, walk);
  if (Object.hasOwn(node, 'name')) textAt(node['name'], at(path, 'name'), DESIGN_LABEL_MAX, false);
  optionalBoolAt(node, 'hidden', path);

  const type = node['type'];
  switch (type) {
    case 'stack':
    case 'grid':
      onlyKeys(node, [...BASE_KEYS, 'layout', 'children'], path);
      if (type === 'stack') checkStackLayout(node['layout'], at(path, 'layout'));
      else checkGridLayout(node['layout'], at(path, 'layout'));
      checkChildren(node['children'], at(path, 'children'), depth, walk);
      return;
    case 'text':
      onlyKeys(node, [...BASE_KEYS, 'text', 'style', 'color', 'draft'], path);
      textAt(node['text'], at(path, 'text'), DESIGN_TEXT_MAX, true);
      oneOf(node['style'], DESIGN_TEXT_STYLES, at(path, 'style'), 'unknown-token');
      oneOf(node['color'], DESIGN_TEXT_COLORS, at(path, 'color'), 'unknown-token');
      optionalBoolAt(node, 'draft', path);
      return;
    case 'slot':
      onlyKeys(node, [...BASE_KEYS, 'label'], path);
      textAt(node['label'], at(path, 'label'), DESIGN_TEXT_MAX, false);
      return;
    case 'component':
      checkComponent(node, path, depth, walk);
      return;
    default:
      fail(
        'shape',
        at(path, 'type'),
        'expected stack, grid, text, component or slot',
        typeof type === 'string' ? type : undefined,
      );
  }
}

function checkComponent(node: Json, path: string, depth: number, walk: Walk): void {
  onlyKeys(node, [...BASE_KEYS, 'component', 'props', 'children', 'slots'], path);
  const name = node['component'];
  if (!isDesignComponentName(name)) {
    fail(
      'unknown-component',
      at(path, 'component'),
      'not in the component registry',
      typeof name === 'string' ? name : undefined,
    );
  }
  const spec = designComponentSpecOf(name);
  const propsPath = at(path, 'props');
  const props = objectAt(node['props'], propsPath);
  for (const [key, value] of Object.entries(props)) {
    const propSpec = Object.hasOwn(spec.props, key) ? spec.props[key] : undefined;
    if (propSpec === undefined) fail('unknown-prop', at(propsPath, key), `${name} has no prop ${key}`, key);
    checkProp(propSpec, value, at(propsPath, key), key);
  }
  if (Object.hasOwn(node, 'children')) {
    if (!spec.acceptsChildren)
      fail('children-not-allowed', at(path, 'children'), `${name} takes no children`, name);
    checkChildren(node['children'], at(path, 'children'), depth, walk);
  }
  if (Object.hasOwn(node, 'slots')) {
    const slotsPath = at(path, 'slots');
    for (const [slot, children] of Object.entries(objectAt(node['slots'], slotsPath))) {
      if (!spec.slots.includes(slot))
        fail('unknown-slot', at(slotsPath, slot), `${name} has no slot ${slot}`, slot);
      checkChildren(children, at(slotsPath, slot), depth, walk);
    }
  }
}

function checkDevice(value: unknown, path: string): void {
  if (typeof value === 'string') {
    oneOf(value, DESIGN_DEVICES, path, 'shape');
    return;
  }
  const size = objectAt(value, path);
  onlyKeys(size, ['w', 'h'], path);
  integerIn(size['w'], DESIGN_CUSTOM_SIZE_LIMITS.min, DESIGN_CUSTOM_SIZE_LIMITS.maxW, at(path, 'w'));
  integerIn(size['h'], DESIGN_CUSTOM_SIZE_LIMITS.min, DESIGN_CUSTOM_SIZE_LIMITS.maxH, at(path, 'h'));
}

function checkFrame(value: unknown, path: string, walk: Walk, frameIds: Set<string>): string | null {
  const frame = objectAt(value, path);
  onlyKeys(frame, FRAME_KEYS, path);
  const id = patternAt(frame['id'], at(path, 'id'), ID, 'an id of letters, digits, - and _ (≤ 64)');
  if (frameIds.has(id)) fail('duplicate-id', at(path, 'id'), 'frame id is used twice', id);
  frameIds.add(id);
  textAt(frame['name'], at(path, 'name'), DESIGN_LABEL_MAX, false);
  patternAt(frame['state'], at(path, 'state'), SLUG, 'a lowercase slug (≤ 40)');
  checkDevice(frame['device'], at(path, 'device'));
  if (Object.hasOwn(frame, 'themes')) {
    const themes = arrayAt(frame['themes'], at(path, 'themes'), 1, DESIGN_THEMES.length);
    themes.forEach((theme, index) => oneOf(theme, DESIGN_THEMES, at(at(path, 'themes'), index), 'shape'));
    if (new Set(themes).size !== themes.length) fail('shape', at(path, 'themes'), 'a theme is listed twice');
  }
  const variant = Object.hasOwn(frame, 'variant')
    ? patternAt(frame['variant'], at(path, 'variant'), SLUG, 'a lowercase slug (≤ 40)')
    : null;
  const rootPath = at(path, 'root');
  const root = objectAt(frame['root'], rootPath);
  if (root['type'] !== 'stack' && root['type'] !== 'grid')
    fail('shape', at(rootPath, 'type'), 'a frame root is a stack or a grid');
  checkNode(root, rootPath, 1, walk);
  return variant;
}

function checkDocument(value: unknown): DesignDocument {
  const doc = objectAt(value, '');
  if (doc['schema'] !== DESIGN_DOC_SCHEMA) {
    fail(
      'schema',
      'schema',
      `expected "${DESIGN_DOC_SCHEMA}"`,
      typeof doc['schema'] === 'string' ? doc['schema'] : undefined,
    );
  }
  onlyKeys(doc, DOC_KEYS, '');
  integerIn(doc['issue'], 1, Number.MAX_SAFE_INTEGER, 'issue');
  patternAt(doc['round'], 'round', ROUND, 'a round such as v1');
  textAt(doc['title'], 'title', DESIGN_LABEL_MAX, false);
  const picked = Object.hasOwn(doc, 'picked')
    ? patternAt(doc['picked'], 'picked', SLUG, 'a lowercase slug (≤ 40)')
    : null;

  const walk: Walk = { nodes: 0, ids: new Set() };
  const frameIds = new Set<string>();
  const variants = new Set<string>();
  arrayAt(doc['frames'], 'frames', 1, DESIGN_DOC_MAX_FRAMES).forEach((frame, index) => {
    const variant = checkFrame(frame, at('frames', index), walk, frameIds);
    if (variant !== null) variants.add(variant);
  });
  if (picked !== null && !variants.has(picked))
    fail('unknown-variant', 'picked', 'no frame has this variant', picked);
  // Every member was checked above, so the value is the document.
  return value as DesignDocument;
}

function refused(reason: DesignDocReason): DesignDocCheck {
  return { ok: false, reason };
}

function tooLarge(bytes: number): DesignDocCheck | null {
  return bytes > DESIGN_DOC_MAX_BYTES
    ? refused({ code: 'too-large', path: '', detail: `${bytes} bytes, over ${DESIGN_DOC_MAX_BYTES}` })
    : null;
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** The walk over plain JSON data, which `JSON.parse` output and a `structuredClone` copy both are. */
function checkData(data: unknown): DesignDocCheck {
  try {
    return { ok: true, doc: checkDocument(data) };
  } catch (error) {
    if (error instanceof Refusal) return refused(error.reason);
    throw error;
  }
}

/**
 * Checks an already parsed value (the console's answer, a fixture). It runs on a plain-data copy and answers that
 * copy, so getters, proxies or a later change to the caller's value never make what was checked differ from what is
 * drawn; the size limit applies to the copy's compact JSON.
 */
export function checkDesignDoc(value: unknown): DesignDocCheck {
  let data: unknown;
  let json: string | undefined;
  try {
    data = structuredClone(value);
    json = JSON.stringify(data);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'DataCloneError') {
      return refused({ code: 'shape', path: '', detail: 'not plain JSON data' });
    }
    // Nesting deep enough to exhaust the stack while copying is over every depth limit.
    if (error instanceof RangeError) {
      return refused({ code: 'too-deep', path: '', detail: `nested deeper than ${DESIGN_DOC_MAX_DEPTH}` });
    }
    throw error;
  }
  if (json === undefined) return refused({ code: 'shape', path: '', detail: 'expected an object' });
  return tooLarge(utf8Bytes(json)) ?? checkData(data);
}

/** Checks a file's text: its UTF-8 size first, then JSON, then the document. */
export function parseDesignDoc(text: string): DesignDocCheck {
  const large = tooLarge(utf8Bytes(text));
  if (large !== null) return large;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return refused({ code: 'not-json', path: '', detail: error.message });
    if (error instanceof RangeError) {
      return refused({ code: 'too-deep', path: '', detail: `nested deeper than ${DESIGN_DOC_MAX_DEPTH}` });
    }
    throw error;
  }
  return checkData(value);
}
