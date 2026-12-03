// Provisional `tc-design/v1` shape and check (UX addendum §1) until #780 S1 lands `checkDesignDoc` and the registry
// in `@shared/contracts`; on that rebase this file is replaced by imports from there. It checks what this renderer
// draws: every id, node type, token name, component and prop is on a list, or the document is refused as a whole.

export const DESIGN_SCHEMA = 'tc-design/v1';
export const DESIGN_NODES_MAX = 4000;
const DEPTH_MAX = 32;
const TEXT_MAX = 2000;

export const SPACE_TOKENS = [
  'space-0',
  'space-1',
  'space-2',
  'space-3',
  'space-4',
  'space-6',
  'space-8',
  'space-10',
] as const;
export type SpaceToken = (typeof SPACE_TOKENS)[number];
export const TEXT_STYLES = [
  'display-xl',
  'display-lg',
  'title',
  'body',
  'body-sm',
  'caption',
  'mono',
] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];
export const TEXT_COLORS = [
  'text',
  'text-2',
  'text-3',
  'accent-text',
  'warning-text',
  'danger-text',
] as const;
export type TextColor = (typeof TEXT_COLORS)[number];
export const SURFACES = ['none', 'bg', 'surface', 'sunken'] as const;
export type Surface = (typeof SURFACES)[number];
const ALIGNS = ['start', 'center', 'end', 'stretch'] as const;
const JUSTIFIES = ['start', 'center', 'end', 'between'] as const;
const SIZES = ['fill', 'hug'] as const;
const DEVICES = ['mac', 'phone'] as const;
export type DesignDevice = (typeof DEVICES)[number] | { readonly w: number; readonly h: number };

export const DEVICE_SIZE: Readonly<
  Record<(typeof DEVICES)[number], { readonly w: number; readonly h: number }>
> = {
  mac: { w: 1440, h: 900 },
  phone: { w: 375, h: 812 },
};

export interface StackLayout {
  readonly dir: 'row' | 'col';
  readonly gap: SpaceToken;
  readonly pad: readonly SpaceToken[];
  readonly align: (typeof ALIGNS)[number];
  readonly justify?: (typeof JUSTIFIES)[number];
  readonly wrap?: boolean;
  readonly width?: (typeof SIZES)[number];
  readonly height?: (typeof SIZES)[number];
}

interface NodeBase {
  readonly id: string;
  readonly name?: string;
  readonly hidden?: boolean;
}
export interface StackNode extends NodeBase {
  readonly type: 'stack';
  readonly layout: StackLayout;
  readonly surface?: { readonly bg: Surface };
  readonly children: readonly DesignNode[];
}
export interface GridNode extends NodeBase {
  readonly type: 'grid';
  readonly columns: readonly number[];
  readonly gap: SpaceToken;
  readonly children: readonly DesignNode[];
}
export interface TextNode extends NodeBase {
  readonly type: 'text';
  readonly text: string;
  readonly style: TextStyle;
  readonly color?: TextColor;
}
export type PropValue = string | number | boolean;
export interface ComponentNode extends NodeBase {
  readonly type: 'component';
  readonly component: ComponentName;
  readonly props: Readonly<Record<string, PropValue>>;
  readonly children?: readonly DesignNode[];
}
export interface SlotNode extends NodeBase {
  readonly type: 'slot';
  readonly label: string;
}
export type DesignNode = StackNode | GridNode | TextNode | ComponentNode | SlotNode;

export interface DesignFrame {
  readonly id: string;
  readonly name: string;
  readonly device: DesignDevice;
  readonly root: DesignNode;
}
export interface DesignDoc {
  readonly schema: typeof DESIGN_SCHEMA;
  readonly frames: readonly DesignFrame[];
}

type PropSpec =
  | { readonly kind: 'text' }
  | { readonly kind: 'number'; readonly min: number; readonly max: number }
  | { readonly kind: 'bool' }
  | { readonly kind: 'enum'; readonly options: readonly string[] };

const text: PropSpec = { kind: 'text' };
const bool: PropSpec = { kind: 'bool' };
const oneOf = (...options: string[]): PropSpec => ({ kind: 'enum', options });

/** The presentational kit this renderer draws (addendum §0 Q3); domain pieces join through S1's registry. */
export const RENDERER_COMPONENTS = {
  Button: {
    children: false,
    props: {
      label: text,
      variant: oneOf('primary', 'secondary', 'quiet', 'danger'),
      size: oneOf('sm', 'md'),
    },
  },
  Chip: {
    children: false,
    props: { label: text, tone: oneOf('neutral', 'accent', 'success', 'warning', 'danger'), dot: bool },
  },
  Card: { children: true, props: { stamp: oneOf('', 'positive', 'negative', 'neutral'), flush: bool } },
  Callout: { children: true, props: { tone: oneOf('neutral', 'success', 'warning', 'danger') } },
  Banner: { children: true, props: { tone: oneOf('warning', 'danger') } },
  StateBlock: {
    children: false,
    props: { kind: oneOf('empty', 'error', 'loading'), title: text, description: text, compact: bool },
  },
  Stats: { children: true, props: { columns: { kind: 'number', min: 1, max: 6 } } },
  Stat: {
    children: false,
    props: { label: text, value: text, sub: text, tone: oneOf('neutral', 'success', 'danger') },
  },
  LiveDot: { children: false, props: { tone: oneOf('accent', 'success') } },
  Meter: {
    children: false,
    props: { value: { kind: 'number', min: 0, max: 1e6 }, max: { kind: 'number', min: 1, max: 1e6 } },
  },
} as const satisfies Readonly<
  Record<string, { readonly children: boolean; readonly props: Readonly<Record<string, PropSpec>> }>
>;
export type ComponentName = keyof typeof RENDERER_COMPONENTS;

export type DesignCheck =
  { readonly ok: true; readonly doc: DesignDoc } | { readonly ok: false; readonly reason: string };

class Refusal extends Error {}

type Fields = Readonly<Record<string, unknown>>;

function fields(
  value: unknown,
  where: string,
  required: readonly string[],
  optional: readonly string[],
): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Refusal(`${where}: not an object`);
  }
  const record = value as Fields;
  for (const key of Object.keys(record)) {
    if (!required.includes(key) && !optional.includes(key)) {
      throw new Refusal(`${where}: unknown key "${key.slice(0, 40)}"`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      throw new Refusal(`${where}: missing "${key}"`);
    }
  }
  return record;
}

function listed<T extends string>(list: readonly T[], value: unknown, where: string): T {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) {
    throw new Refusal(`${where}: not one of ${list.join(', ')}`);
  }
  return value as T;
}

function plainText(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length > TEXT_MAX) {
    throw new Refusal(`${where}: not text up to ${TEXT_MAX} characters`);
  }
  return value;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

class Checker {
  private readonly ids = new Set<string>();
  private count = 0;

  id(value: unknown, where: string): string {
    if (typeof value !== 'string' || !ID.test(value)) {
      throw new Refusal(`${where}: bad id`);
    }
    if (this.ids.has(value)) {
      throw new Refusal(`${where}: duplicate id "${value}"`);
    }
    this.ids.add(value);
    return value;
  }

  node(value: unknown, depth: number): void {
    this.count += 1;
    if (this.count > DESIGN_NODES_MAX) {
      throw new Refusal(`more than ${DESIGN_NODES_MAX} nodes`);
    }
    if (depth > DEPTH_MAX) {
      throw new Refusal(`nested deeper than ${DEPTH_MAX}`);
    }
    const base = ['id', 'type'];
    const common = ['name', 'hidden'];
    const type = typeof value === 'object' && value !== null ? (value as Fields)['type'] : undefined;
    switch (type) {
      case 'stack': {
        const node = fields(value, 'stack', [...base, 'layout', 'children'], [...common, 'surface']);
        this.common(node, 'stack');
        this.layout(node['layout']);
        if (node['surface'] !== undefined) {
          listed(SURFACES, fields(node['surface'], 'surface', ['bg'], [])['bg'], 'surface.bg');
        }
        this.children(node['children'], depth);
        return;
      }
      case 'grid': {
        const node = fields(value, 'grid', [...base, 'columns', 'gap', 'children'], common);
        this.common(node, 'grid');
        const columns = node['columns'];
        if (
          !Array.isArray(columns) ||
          columns.length === 0 ||
          columns.length > 12 ||
          !columns.every((fr) => Number.isInteger(fr) && fr >= 1 && fr <= 12)
        ) {
          throw new Refusal('grid.columns: 1 to 12 fr counts of 1 to 12');
        }
        listed(SPACE_TOKENS, node['gap'], 'grid.gap');
        this.children(node['children'], depth);
        return;
      }
      case 'text': {
        const node = fields(value, 'text', [...base, 'text', 'style'], [...common, 'color']);
        this.common(node, 'text');
        plainText(node['text'], 'text.text');
        listed(TEXT_STYLES, node['style'], 'text.style');
        if (node['color'] !== undefined) {
          listed(TEXT_COLORS, node['color'], 'text.color');
        }
        return;
      }
      case 'component': {
        const node = fields(value, 'component', [...base, 'component', 'props'], [...common, 'children']);
        this.common(node, 'component');
        const name = node['component'];
        if (typeof name !== 'string' || !Object.hasOwn(RENDERER_COMPONENTS, name)) {
          throw new Refusal(`unknown component "${String(name).slice(0, 40)}"`);
        }
        const spec = RENDERER_COMPONENTS[name as ComponentName];
        this.props(name, node['props'], spec.props);
        if (node['children'] !== undefined) {
          if (!spec.children) {
            throw new Refusal(`${name} takes no children`);
          }
          this.children(node['children'], depth);
        }
        return;
      }
      case 'slot': {
        const node = fields(value, 'slot', [...base, 'label'], common);
        this.common(node, 'slot');
        plainText(node['label'], 'slot.label');
        return;
      }
      default:
        throw new Refusal(`unknown node type "${String(type).slice(0, 40)}"`);
    }
  }

  private common(node: Fields, where: string): void {
    this.id(node['id'], where);
    if (node['name'] !== undefined) {
      plainText(node['name'], `${where}.name`);
    }
    if (node['hidden'] !== undefined && typeof node['hidden'] !== 'boolean') {
      throw new Refusal(`${where}.hidden: not a boolean`);
    }
  }

  private layout(value: unknown): void {
    const layout = fields(
      value,
      'layout',
      ['dir', 'gap', 'pad', 'align'],
      ['justify', 'wrap', 'width', 'height'],
    );
    listed(['row', 'col'], layout['dir'], 'layout.dir');
    listed(SPACE_TOKENS, layout['gap'], 'layout.gap');
    const pad = layout['pad'];
    if (!Array.isArray(pad) || pad.length < 1 || pad.length > 4) {
      throw new Refusal('layout.pad: 1 to 4 space tokens');
    }
    pad.forEach((token) => listed(SPACE_TOKENS, token, 'layout.pad'));
    listed(ALIGNS, layout['align'], 'layout.align');
    if (layout['justify'] !== undefined) listed(JUSTIFIES, layout['justify'], 'layout.justify');
    if (layout['wrap'] !== undefined && typeof layout['wrap'] !== 'boolean') {
      throw new Refusal('layout.wrap: not a boolean');
    }
    if (layout['width'] !== undefined) listed(SIZES, layout['width'], 'layout.width');
    if (layout['height'] !== undefined) listed(SIZES, layout['height'], 'layout.height');
  }

  private props(component: string, value: unknown, specs: Readonly<Record<string, PropSpec>>): void {
    const props = fields(value, `${component}.props`, [], Object.keys(specs));
    for (const [key, prop] of Object.entries(props)) {
      const spec = specs[key];
      const where = `${component}.${key}`;
      if (spec === undefined) {
        throw new Refusal(`${where}: unknown prop`);
      }
      if (spec.kind === 'text') {
        plainText(prop, where);
      } else if (spec.kind === 'bool') {
        if (typeof prop !== 'boolean') throw new Refusal(`${where}: not a boolean`);
      } else if (spec.kind === 'number') {
        if (typeof prop !== 'number' || !Number.isFinite(prop) || prop < spec.min || prop > spec.max) {
          throw new Refusal(`${where}: not a number from ${spec.min} to ${spec.max}`);
        }
      } else {
        listed(spec.options, prop, where);
      }
    }
  }

  private children(value: unknown, depth: number): void {
    if (!Array.isArray(value)) {
      throw new Refusal('children: not a list');
    }
    value.forEach((child) => this.node(child, depth + 1));
  }

  device(value: unknown): void {
    if (typeof value === 'string') {
      listed(DEVICES, value, 'frame.device');
      return;
    }
    const custom = fields(value, 'frame.device', ['w', 'h'], []);
    const ok = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 200 && (n as number) <= 3840;
    if (!ok(custom['w']) || !ok(custom['h'])) {
      throw new Refusal('frame.device: w and h from 200 to 3840');
    }
  }
}

/** Accepts only a document whose every part this renderer knows; the reason is plain text for the owner. */
export function checkDesignDoc(input: unknown): DesignCheck {
  try {
    const doc = fields(input, 'document', ['schema', 'frames'], ['issue', 'round', 'title', 'picked']);
    if (doc['schema'] !== DESIGN_SCHEMA) {
      throw new Refusal(`schema is not ${DESIGN_SCHEMA}`);
    }
    const frames = doc['frames'];
    if (!Array.isArray(frames) || frames.length === 0) {
      throw new Refusal('frames: none');
    }
    const checker = new Checker();
    for (const value of frames) {
      const frame = fields(value, 'frame', ['id', 'name', 'device', 'root'], ['state', 'themes', 'variant']);
      checker.id(frame['id'], 'frame');
      plainText(frame['name'], 'frame.name');
      checker.device(frame['device']);
      checker.node(frame['root'], 0);
    }
    return { ok: true, doc: input as DesignDoc };
  } catch (error: unknown) {
    if (error instanceof Refusal) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
}

/** Every node id of a frame, the set the console checks the renderer's answers against. */
export function nodeIdsOf(root: DesignNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: DesignNode): void => {
    ids.add(node.id);
    if (node.type === 'stack' || node.type === 'grid') node.children.forEach(walk);
    if (node.type === 'component') node.children?.forEach(walk);
  };
  walk(root);
  return ids;
}

export function frameSizeOf(device: DesignDevice): { readonly w: number; readonly h: number } {
  return typeof device === 'string' ? DEVICE_SIZE[device] : device;
}
