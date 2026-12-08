/**
 * `tc-design/v1` (#780 «Живые блоки»): one design round as a tree of live kit blocks, written by the designer agent to
 * `docs/design/<N-slug>/<round>/design.json` and drawn by the sandboxed renderer. Every value is a kit component name,
 * a typed prop or a token name; nothing in a document is CSS, HTML, a script or a URL. `checkDesignDoc` is the one gate:
 * a document is valid as a whole or rejected with one reason, never half-drawn.
 */

import { designComponentSpecOf, type DesignComponentName, type DesignPropValue } from './design-registry';

export const DESIGN_DOC_SCHEMA = 'tc-design/v1';

/** Read limits: the Worker reads the file at a PR head and the renderer draws it in one pass. */
export const DESIGN_DOC_MAX_BYTES = 512 * 1024;
export const DESIGN_DOC_MAX_NODES = 4000;
/** Root is depth 1. Far deeper than any real layout; it bounds recursion in every reader. */
export const DESIGN_DOC_MAX_DEPTH = 32;
export const DESIGN_DOC_MAX_FRAMES = 64;
/** Characters of a text node or slot label. */
export const DESIGN_TEXT_MAX = 2000;
/** Characters of a title, a frame or layer name, and a text prop unless its spec says otherwise. */
export const DESIGN_LABEL_MAX = 200;

/** The kit's spacing scale (`--space-*` in tokens.css) a gap or padding may use. */
export const DESIGN_SPACE_TOKENS = [
  'space-0',
  'space-1',
  'space-2',
  'space-3',
  'space-4',
  'space-5',
  'space-6',
  'space-7',
  'space-8',
  'space-10',
  'space-12',
  'space-16',
] as const;
export type DesignSpaceToken = (typeof DESIGN_SPACE_TOKENS)[number];

/** Named type roles; the renderer maps each to the kit's font, size and weight tokens. */
export const DESIGN_TEXT_STYLES = [
  'display-xl',
  'display-lg',
  'title',
  'body',
  'body-sm',
  'caption',
  'mono',
] as const;
export type DesignTextStyle = (typeof DESIGN_TEXT_STYLES)[number];

/** Text colour tokens (`--text`, `--text-2`, …). */
export const DESIGN_TEXT_COLORS = [
  'text',
  'text-2',
  'text-3',
  'accent-text',
  'success-text',
  'warning-text',
  'danger-text',
  'receipt-text',
] as const;
export type DesignTextColor = (typeof DESIGN_TEXT_COLORS)[number];

/** A layout block's background: kit surfaces only; `night` is the «Пульт» look (#1154), never a raw colour. */
export const DESIGN_SURFACES = ['none', 'surface', 'sunken', 'night'] as const;
export type DesignSurface = (typeof DESIGN_SURFACES)[number];

/** The kit's radii (`--r-*`); shown read-only for now, no node member takes one yet. */
export const DESIGN_RADIUS_TOKENS = [
  'r-xs',
  'r-sm',
  'r-md',
  'r-lg',
  'r-pill',
  'r-round',
  'r-sheet',
  'r-surface',
] as const;
export type DesignRadiusToken = (typeof DESIGN_RADIUS_TOKENS)[number];

/**
 * Every token name a document may use, by kind. `space`, `radius` and `textColor` are `tokens.css` names without
 * `--`; `textStyle` and `surface` are named roles the renderer maps onto kit tokens and classes.
 * `tools/tc-design`'s `tokens.spec.ts` fails when these and `tokens.css` disagree.
 */
export const DESIGN_TOKENS = {
  space: DESIGN_SPACE_TOKENS,
  radius: DESIGN_RADIUS_TOKENS,
  textStyle: DESIGN_TEXT_STYLES,
  textColor: DESIGN_TEXT_COLORS,
  surface: DESIGN_SURFACES,
} as const;

export const DESIGN_THEMES = ['light', 'dark'] as const;
export type DesignTheme = (typeof DESIGN_THEMES)[number];

export const DESIGN_DEVICES = ['mac', 'phone'] as const;
export type DesignDeviceName = (typeof DESIGN_DEVICES)[number];

export interface DesignSize {
  readonly w: number;
  readonly h: number;
}

/** A named device, or a custom frame size within `DESIGN_CUSTOM_SIZE_LIMITS`. */
export type DesignFrameDevice = DesignDeviceName | DesignSize;

export const DESIGN_DEVICE_SIZE: Readonly<Record<DesignDeviceName, DesignSize>> = {
  mac: { w: 1440, h: 900 },
  phone: { w: 375, h: 812 },
};

export const DESIGN_CUSTOM_SIZE_LIMITS = { min: 240, maxW: 2560, maxH: 1600 } as const;

export const DESIGN_STACK_DIRS = ['row', 'col'] as const;
export const DESIGN_ALIGNS = ['start', 'center', 'end', 'stretch'] as const;
export const DESIGN_JUSTIFIES = ['start', 'center', 'end', 'between'] as const;
export type DesignStackDir = (typeof DESIGN_STACK_DIRS)[number];
export type DesignAlign = (typeof DESIGN_ALIGNS)[number];
export type DesignJustify = (typeof DESIGN_JUSTIFIES)[number];

/** Columns of a grid, each an fr share. */
export const DESIGN_GRID_MAX_COLUMNS = 12;

/** «Стек»: auto-layout in one direction. Every field is required, so readers need no defaults. */
export interface DesignStackLayout {
  readonly dir: DesignStackDir;
  readonly gap: DesignSpaceToken;
  readonly pad: DesignSpaceToken;
  readonly align: DesignAlign;
  readonly justify: DesignJustify;
  readonly wrap: boolean;
  /** Takes the free space of its parent stack. */
  readonly grow: boolean;
  readonly surface: DesignSurface;
}

/** «Сетка»: columns as fr shares (`[1, 1, 2]`). */
export interface DesignGridLayout {
  readonly columns: readonly number[];
  readonly gap: DesignSpaceToken;
  readonly pad: DesignSpaceToken;
  readonly align: DesignAlign;
  readonly grow: boolean;
  readonly surface: DesignSurface;
}

interface DesignNodeBase {
  /** Stable and unique in the document: comments and revision ops point at it. */
  readonly id: string;
  /** The layer name the owner sees. */
  readonly name?: string;
  readonly hidden?: boolean;
}

export interface DesignStackNode extends DesignNodeBase {
  readonly type: 'stack';
  readonly layout: DesignStackLayout;
  readonly children: readonly DesignNode[];
}

export interface DesignGridNode extends DesignNodeBase {
  readonly type: 'grid';
  readonly layout: DesignGridLayout;
  readonly children: readonly DesignNode[];
}

/** «Текст»: plain text, rendered by interpolation only. */
export interface DesignTextNode extends DesignNodeBase {
  readonly type: 'text';
  readonly text: string;
  readonly style: DesignTextStyle;
  readonly color: DesignTextColor;
  /** Owner-typed text that waits for the agent to turn it into copy keys (addendum §0 Q6). */
  readonly draft?: boolean;
}

/**
 * A registry component with typed props. `children` fill its default content and `slots` its named places, each only
 * where the registry says the component has them.
 */
export interface DesignComponentNode extends DesignNodeBase {
  readonly type: 'component';
  readonly component: DesignComponentName;
  readonly props: Readonly<Record<string, DesignPropValue>>;
  readonly children?: readonly DesignNode[];
  readonly slots?: Readonly<Record<string, readonly DesignNode[]>>;
}

/** «Место»: an empty, labelled place for a part not designed yet («сюда — список задач»). */
export interface DesignSlotNode extends DesignNodeBase {
  readonly type: 'slot';
  readonly label: string;
}

export type DesignNode =
  DesignStackNode | DesignGridNode | DesignTextNode | DesignComponentNode | DesignSlotNode;
export type DesignNodeType = DesignNode['type'];
export type DesignLayoutNode = DesignStackNode | DesignGridNode;

export interface DesignFrame {
  /** Stable and unique in the document. */
  readonly id: string;
  readonly name: string;
  /** The state column on the board (`running`, `empty`, …). */
  readonly state: string;
  readonly device: DesignFrameDevice;
  /** Themes the frame is shown in; absent means both. */
  readonly themes?: readonly DesignTheme[];
  /** The direction this frame belongs to in a directions round; `picked` names one. */
  readonly variant?: string;
  readonly root: DesignLayoutNode;
}

export interface DesignDocument {
  readonly schema: typeof DESIGN_DOC_SCHEMA;
  readonly issue: number;
  /** `v1`, `v2`, … — the round folder. */
  readonly round: string;
  readonly title: string;
  /** The chosen variant of a directions round; must be a `variant` of some frame. */
  readonly picked?: string;
  readonly frames: readonly DesignFrame[];
}

/** Children of any node in layer order (a component's slots, in registry order, then its children); empty for leaves. */
export function designChildrenOf(node: DesignNode): readonly DesignNode[] {
  switch (node.type) {
    case 'stack':
    case 'grid':
      return node.children;
    case 'component': {
      const slots = node.slots ?? {};
      const slotted = designComponentSpecOf(node.component).slots.flatMap((name) => slots[name] ?? []);
      return [...slotted, ...(node.children ?? [])];
    }
    case 'text':
    case 'slot':
      return [];
  }
}

export function designFrameSize(device: DesignFrameDevice): DesignSize {
  return typeof device === 'string' ? DESIGN_DEVICE_SIZE[device] : device;
}
