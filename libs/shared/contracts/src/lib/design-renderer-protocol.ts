import { DESIGN_DOC_REASON_CODES, type DesignDocReasonCode } from './design-check';
import { DESIGN_LABEL_MAX, DESIGN_THEMES, type DesignTheme } from './design-doc';
import { isCount, isString } from './guards';
import { LANGUAGES, type Language } from './languages';

/**
 * The message protocol between the console and the design renderer (#780 S3, UX addendum §2). The renderer runs in
 * `<iframe sandbox="allow-scripts">` at an opaque origin, so each side trusts the other only as far as these parsers
 * say: an unknown kind, an extra key, a wrong type or an out-of-range value drops the whole message, never part of it.
 *
 * In (console → renderer): the document, the frame to draw, the theme, the language and the mode. Out (renderer →
 * console): ready, the node boxes after each render, a failure reason, and the owner's select / hover / text-edit
 * gestures. Boxes and ids are the only things the canvas acts on, and the console accepts only ids of the document
 * it sent.
 */

/** The renderer's page on the console origin; the console frames nothing else of its own origin. */
export const DESIGN_RENDERER_PATH = '/design-renderer/';

/**
 * The renderer page's Content-Security-Policy, for its one inline script named by `scriptHash` (`'sha256-…'`): no
 * network at all, framed only by its own origin's host, and sandboxed even when opened directly. The api Worker
 * serves the page with it, and `tc-design shoot` (#1266) renders the same page under the same policy.
 */
export function designRendererPolicyOf(scriptHash: string): string {
  return [
    "default-src 'none'",
    `script-src ${scriptHash}`,
    // Angular adds component styles as <style> elements at run time; nothing can load through it (no network).
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    'sandbox allow-scripts',
  ].join('; ');
}
export const DESIGN_PROTOCOL_VERSION = 1;
/** Matches the document's node cap (addendum §1): one box per node at most. */
export const DESIGN_BOXES_MAX = 4000;
/** The longest text an inline edit may send back; the revision's own limits apply later (S6). */
export const DESIGN_EDIT_TEXT_MAX = 2000;
/** The longest failure detail shown to the owner, plain text. */
export const DESIGN_FAILURE_DETAIL_MAX = 200;
/** Any box coordinate beyond this is not a layout of a 1440 × 900 or 375 × 812 frame but a bug or an attack. */
export const DESIGN_BOX_COORD_MAX = 100_000;

/** `data-motion` inside the frame: the owner's motion setting, never inherited from the app's document. */
export const DESIGN_MOTIONS = ['full', 'reduce'] as const;
export type DesignMotion = (typeof DESIGN_MOTIONS)[number];
/** The kit's own copy follows the console's languages (#782); the design's text is the document's. */
export const DESIGN_LANGS = LANGUAGES;
export type DesignLang = Language;
/** `view` is read-only (Обзор); `edit` lets the owner select, hover and edit text in place (Правка). */
export const DESIGN_RENDER_MODES = ['view', 'edit'] as const;
export type DesignRenderMode = (typeof DESIGN_RENDER_MODES)[number];
export const DESIGN_RENDER_FAILURES = ['doc-invalid', 'frame-not-found', 'render-error'] as const;
export type DesignRenderFailure = (typeof DESIGN_RENDER_FAILURES)[number];

// ───────────── console → renderer ─────────────

export interface DesignRenderMessage {
  readonly kind: 'tc-design:render';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  /** Increases with every render the console asks for; the renderer echoes it, so a stale answer is dropped. */
  readonly seq: number;
  /** The `tc-design/v1` document, untrusted until the renderer's own check passes. */
  readonly doc: unknown;
  readonly frameId: string;
  readonly theme: DesignTheme;
  readonly motion: DesignMotion;
  readonly lang: DesignLang;
  readonly mode: DesignRenderMode;
}

export interface DesignThemeMessage {
  readonly kind: 'tc-design:theme';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly theme: DesignTheme;
}

export type DesignHostMessage = DesignRenderMessage | DesignThemeMessage;

// ───────────── renderer → console ─────────────

export interface DesignNodeBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DesignReadyMessage {
  readonly kind: 'tc-design:ready';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
}

export interface DesignRenderedMessage {
  readonly kind: 'tc-design:rendered';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly seq: number;
  readonly boxes: readonly DesignNodeBox[];
}

export interface DesignFailedMessage {
  readonly kind: 'tc-design:failed';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly seq: number;
  readonly reason: DesignRenderFailure;
  /** The `tc-design/v1` check's reason for `doc-invalid`, which the console words in its own copy; else `null`. */
  readonly code: DesignDocReasonCode | null;
  /** The offending name (a component, prop or token), plain text; `''` when there is none. */
  readonly value: string;
  /** English, for logs only; never shown as markup. */
  readonly detail: string;
}

export interface DesignSelectMessage {
  readonly kind: 'tc-design:select';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly id: string;
}

export interface DesignHoverMessage {
  readonly kind: 'tc-design:hover';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly id: string | null;
}

export interface DesignEditTextMessage {
  readonly kind: 'tc-design:edit-text';
  readonly v: typeof DESIGN_PROTOCOL_VERSION;
  readonly id: string;
  readonly text: string;
}

export type DesignRendererMessage =
  | DesignReadyMessage
  | DesignRenderedMessage
  | DesignFailedMessage
  | DesignSelectMessage
  | DesignHoverMessage
  | DesignEditTextMessage;

// ───────────── guards ─────────────

type Fields = Readonly<Record<string, unknown>>;

/** A plain object with exactly `keys`: no missing, no extra (an extra key is a sender this protocol does not know). */
function exactly(value: unknown, keys: readonly string[]): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    return false;
  }
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/** A document id (frame or node) as the protocol carries it; membership in the document is the caller's check. */
export const isDesignId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

const isBoundedText = (value: unknown, max: number): value is string =>
  isString(value) && value.length <= max;
const isSeq = (value: unknown): value is number => isCount(value) && value <= Number.MAX_SAFE_INTEGER;
const isCoord = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= DESIGN_BOX_COORD_MAX;
const isLength = (value: unknown): value is number => isCoord(value) && value >= 0;

function isVersioned(value: Fields): boolean {
  return value['v'] === DESIGN_PROTOCOL_VERSION;
}

function kindOf(value: unknown): string | null {
  return typeof value === 'object' && value !== null && isString((value as Fields)['kind'])
    ? ((value as Fields)['kind'] as string)
    : null;
}

/**
 * What the renderer accepts from the console. The document stays `unknown` here; the renderer validates it with the
 * `tc-design/v1` check before drawing anything.
 */
export function parseHostMessage(data: unknown): DesignHostMessage | null {
  switch (kindOf(data)) {
    case 'tc-design:render':
      if (
        exactly(data, ['kind', 'v', 'seq', 'doc', 'frameId', 'theme', 'motion', 'lang', 'mode']) &&
        isVersioned(data) &&
        isSeq(data['seq']) &&
        isDesignId(data['frameId']) &&
        oneOf(DESIGN_THEMES, data['theme']) &&
        oneOf(DESIGN_MOTIONS, data['motion']) &&
        oneOf(DESIGN_LANGS, data['lang']) &&
        oneOf(DESIGN_RENDER_MODES, data['mode'])
      ) {
        return data as unknown as DesignRenderMessage;
      }
      return null;
    case 'tc-design:theme':
      return exactly(data, ['kind', 'v', 'theme']) && isVersioned(data) && oneOf(DESIGN_THEMES, data['theme'])
        ? (data as unknown as DesignThemeMessage)
        : null;
    default:
      return null;
  }
}

function boxesOf(value: unknown, knownIds: ReadonlySet<string>): DesignNodeBox[] | null {
  if (!Array.isArray(value) || value.length > DESIGN_BOXES_MAX) {
    return null;
  }
  const seen = new Set<string>();
  const boxes: DesignNodeBox[] = [];
  for (const box of value) {
    if (
      !exactly(box, ['id', 'x', 'y', 'w', 'h']) ||
      !isDesignId(box['id']) ||
      !knownIds.has(box['id']) ||
      seen.has(box['id']) ||
      !isCoord(box['x']) ||
      !isCoord(box['y']) ||
      !isLength(box['w']) ||
      !isLength(box['h'])
    ) {
      return null;
    }
    seen.add(box['id']);
    // A fresh object: nothing of the sender's object (a getter, a prototype) reaches the canvas.
    boxes.push({ id: box['id'], x: box['x'], y: box['y'], w: box['w'], h: box['h'] });
  }
  return boxes;
}

const isKnownId = (value: unknown, knownIds: ReadonlySet<string>): value is string =>
  isDesignId(value) && knownIds.has(value);

/**
 * What the console accepts from the renderer. `knownIds` are the node ids of the document the console sent; an id
 * outside it (a box, a selection, an edit) drops the message. Returns a fresh object, never the sender's.
 */
export function parseRendererMessage(
  data: unknown,
  knownIds: ReadonlySet<string>,
): DesignRendererMessage | null {
  const v = DESIGN_PROTOCOL_VERSION;
  switch (kindOf(data)) {
    case 'tc-design:ready':
      return exactly(data, ['kind', 'v']) && isVersioned(data) ? { kind: 'tc-design:ready', v } : null;
    case 'tc-design:rendered': {
      if (!exactly(data, ['kind', 'v', 'seq', 'boxes']) || !isVersioned(data) || !isSeq(data['seq'])) {
        return null;
      }
      const boxes = boxesOf(data['boxes'], knownIds);
      return boxes === null ? null : { kind: 'tc-design:rendered', v, seq: data['seq'], boxes };
    }
    case 'tc-design:failed':
      return exactly(data, ['kind', 'v', 'seq', 'reason', 'code', 'value', 'detail']) &&
        isVersioned(data) &&
        isSeq(data['seq']) &&
        oneOf(DESIGN_RENDER_FAILURES, data['reason']) &&
        (data['code'] === null || oneOf(DESIGN_DOC_REASON_CODES, data['code'])) &&
        isBoundedText(data['value'], DESIGN_LABEL_MAX) &&
        isBoundedText(data['detail'], DESIGN_FAILURE_DETAIL_MAX)
        ? {
            kind: 'tc-design:failed',
            v,
            seq: data['seq'],
            reason: data['reason'],
            code: data['code'],
            value: data['value'],
            detail: data['detail'],
          }
        : null;
    case 'tc-design:select':
      return exactly(data, ['kind', 'v', 'id']) && isVersioned(data) && isKnownId(data['id'], knownIds)
        ? { kind: 'tc-design:select', v, id: data['id'] }
        : null;
    case 'tc-design:hover':
      return exactly(data, ['kind', 'v', 'id']) &&
        isVersioned(data) &&
        (data['id'] === null || isKnownId(data['id'], knownIds))
        ? { kind: 'tc-design:hover', v, id: data['id'] }
        : null;
    case 'tc-design:edit-text':
      return exactly(data, ['kind', 'v', 'id', 'text']) &&
        isVersioned(data) &&
        isKnownId(data['id'], knownIds) &&
        isString(data['text']) &&
        data['text'].length <= DESIGN_EDIT_TEXT_MAX
        ? { kind: 'tc-design:edit-text', v, id: data['id'], text: data['text'] }
        : null;
    default:
      return null;
  }
}

/**
 * The console's check of a `message` event before it parses one: it came from this frame's own window and from an
 * opaque origin. A renderer that somehow had an origin (its sandbox lifted, or another page in the frame) is refused.
 */
export function isFromRenderer(event: { readonly origin: string; readonly fromFrame: boolean }): boolean {
  return event.fromFrame && event.origin === 'null';
}

/**
 * The renderer's check of a `message` event: it came from the window that framed it, and that window is on the
 * renderer's own URL origin (the console). `ownUrlOrigin` is `location.origin`, the URL's origin, which stays the
 * console's even though the sandboxed document's own origin is opaque.
 */
export function isFromConsole(event: {
  readonly origin: string;
  readonly fromParent: boolean;
  readonly ownUrlOrigin: string;
}): boolean {
  return event.fromParent && event.ownUrlOrigin !== 'null' && event.origin === event.ownUrlOrigin;
}

/**
 * The node ids of one frame of a document the console is about to send, read structurally (`root`, then each
 * node's `children` and `slots` lists). The console accepts the renderer's answers about these ids only; it does not
 * judge the document, which the renderer checks in full. Stops at `DESIGN_BOXES_MAX` ids.
 */
export function designNodeIdsOf(doc: unknown, frameId: string): ReadonlySet<string> {
  const ids = new Set<string>();
  const frames = typeof doc === 'object' && doc !== null ? (doc as Fields)['frames'] : undefined;
  if (!Array.isArray(frames)) {
    return ids;
  }
  const frame: unknown = frames.find(
    (candidate: unknown) =>
      typeof candidate === 'object' && candidate !== null && (candidate as Fields)['id'] === frameId,
  );
  const pending: unknown[] = frame === undefined ? [] : [(frame as Fields)['root']];
  while (pending.length > 0 && ids.size < DESIGN_BOXES_MAX) {
    const node = pending.pop();
    if (typeof node !== 'object' || node === null) continue;
    const fields = node as Fields;
    if (isDesignId(fields['id'])) ids.add(fields['id']);
    if (Array.isArray(fields['children'])) pending.push(...(fields['children'] as unknown[]));
    const slots = fields['slots'];
    if (typeof slots === 'object' && slots !== null) {
      for (const slot of Object.values(slots as Fields)) {
        if (Array.isArray(slot)) pending.push(...(slot as unknown[]));
      }
    }
  }
  return ids;
}
