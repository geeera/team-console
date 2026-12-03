/**
 * `DESIGN_COMPONENTS` (#780 addendum §0 Q3): the components a `tc-design/v1` document may name. Presentational kit
 * pieces (`source: 'kit'`) and the domain pieces the renderer draws with mock data and no actions (`source: 'domain'`).
 * A name, prop or prop value off this list makes the document invalid. Prop labels are console copy, not contract.
 */

export const DESIGN_PROP_KINDS = ['text', 'enum', 'bool', 'number'] as const;
export type DesignPropKind = (typeof DESIGN_PROP_KINDS)[number];

export type DesignPropValue = string | number | boolean;

export type DesignPropSpec =
  | { readonly kind: 'text'; readonly maxLength?: number }
  | { readonly kind: 'enum'; readonly options: readonly string[] }
  | { readonly kind: 'bool' }
  | { readonly kind: 'number'; readonly min: number; readonly max: number; readonly integer: boolean };

export interface DesignComponentSpec {
  readonly source: 'kit' | 'domain';
  /** In inspector order. Every prop is optional; the renderer falls back to the component's own default. */
  readonly props: Readonly<Record<string, DesignPropSpec>>;
  readonly acceptsChildren: boolean;
  /** Kit tokens the component reads (`--name`), shown read-only in the inspector. */
  readonly tokens: readonly string[];
}

const TEXT: DesignPropSpec = { kind: 'text' };
const BOOL: DesignPropSpec = { kind: 'bool' };
const enumOf = (...options: string[]): DesignPropSpec => ({ kind: 'enum', options });
const intIn = (min: number, max: number): DesignPropSpec => ({ kind: 'number', min, max, integer: true });

export const DESIGN_COMPONENTS = {
  Button: {
    source: 'kit',
    acceptsChildren: false,
    props: {
      label: TEXT,
      variant: enumOf('primary', 'secondary', 'quiet', 'danger'),
      size: enumOf('sm', 'md'),
      // '' is "no icon".
      icon: enumOf('', 'play', 'pause', 'check', 'x', 'refresh', 'settings'),
    },
    tokens: ['--accent', '--accent-contrast', '--border-strong', '--r-md', '--fs-sm', '--space-4'],
  },
  Chip: {
    source: 'kit',
    acceptsChildren: false,
    props: { label: TEXT, tone: enumOf('neutral', 'accent', 'success', 'warning', 'danger'), dot: BOOL },
    tokens: ['--accent-soft', '--accent-text', '--r-pill', '--fs-xs'],
  },
  Card: {
    source: 'kit',
    acceptsChildren: true,
    // '' is "no stamp".
    props: { stamp: enumOf('', 'positive', 'negative', 'neutral'), flush: BOOL },
    tokens: ['--surface', '--border', '--r-lg', '--shadow-1', '--space-4'],
  },
  Callout: {
    source: 'kit',
    acceptsChildren: true,
    props: { tone: enumOf('neutral', 'success', 'warning', 'danger') },
    tokens: ['--warning-soft', '--warning-text', '--r-md', '--space-3'],
  },
  Banner: {
    source: 'kit',
    acceptsChildren: true,
    props: { tone: enumOf('warning', 'danger') },
    tokens: ['--warning-soft', '--warning-text', '--border-w-strong'],
  },
  StateBlock: {
    source: 'kit',
    acceptsChildren: false,
    props: { kind: enumOf('empty', 'error', 'loading'), title: TEXT, description: TEXT, compact: BOOL },
    tokens: ['--text-2', '--font-display', '--space-6'],
  },
  Switch: {
    source: 'kit',
    acceptsChildren: false,
    props: { on: BOOL, label: TEXT },
    tokens: ['--switch-w', '--switch-thumb', '--accent', '--r-pill'],
  },
  Stats: {
    source: 'kit',
    acceptsChildren: true,
    props: { columns: intIn(1, 6) },
    tokens: ['--border', '--space-4'],
  },
  Stat: {
    source: 'kit',
    acceptsChildren: false,
    props: { label: TEXT, value: TEXT, sub: TEXT, tone: enumOf('neutral', 'success', 'danger') },
    tokens: ['--font-display', '--fs-2xl', '--text-2', '--success-text'],
  },
  LiveDot: {
    source: 'kit',
    acceptsChildren: false,
    props: { tone: enumOf('accent', 'success') },
    tokens: ['--accent', '--dur-pulse'],
  },
  Meter: {
    source: 'kit',
    acceptsChildren: false,
    props: { value: intIn(0, 1_000_000), max: intIn(1, 1_000_000) },
    tokens: ['--accent', '--bg-sunken', '--r-pill'],
  },
  // #781's graph node, drawn from props alone.
  TeamNode: {
    source: 'domain',
    acceptsChildren: false,
    props: {
      name: TEXT,
      family: enumOf('intake', 'plan', 'build', 'check', 'guard', 'ship'),
      state: enumOf('idle', 'queued', 'working', 'waiting'),
      line: TEXT,
      model: TEXT,
      chips: TEXT,
    },
    tokens: ['--surface', '--border-strong', '--text', '--r-md'],
  },
  FlowArrow: {
    source: 'domain',
    acceptsChildren: false,
    props: { dir: enumOf('row', 'col'), active: BOOL },
    tokens: ['--border-strong', '--accent'],
  },
} as const satisfies Readonly<Record<string, DesignComponentSpec>>;

export type DesignComponentName = keyof typeof DESIGN_COMPONENTS;

/** Own keys only, so `toString` or `__proto__` never pass for a component. */
export function isDesignComponentName(value: unknown): value is DesignComponentName {
  return typeof value === 'string' && Object.hasOwn(DESIGN_COMPONENTS, value);
}

export function designComponentSpecOf(name: DesignComponentName): DesignComponentSpec {
  return DESIGN_COMPONENTS[name];
}
