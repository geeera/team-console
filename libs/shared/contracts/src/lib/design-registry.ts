/**
 * `DESIGN_COMPONENTS` (#780 addendum §0 Q3): the components a `tc-design/v1` document may name. The presentational kit
 * (`source: 'kit'`, `@console/shared/ui`) and the domain pieces the renderer draws from props alone, with mock data and
 * no actions (`source: 'domain'`). A name, prop, prop value or slot off this list makes the document invalid.
 *
 * Not here on purpose: form controls (Field, DatePicker, Choice, Segmented, PickerButton, Tabs), overlays (Sheet,
 * Menu, Toast, Tooltip) and behaviour without a look of its own (Frame, CopyCode, Arrival, TabBar, PinnedColumn, the
 * focus and motion helpers). They need state the sandbox does not have; they join when the palette does (§0 Q4).
 * Prop labels are console copy, not contract.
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
  /** In inspector order. Every prop is optional: an absent one is the component's own default. */
  readonly props: Readonly<Record<string, DesignPropSpec>>;
  /** Takes the component's default content (`<ng-content />`). */
  readonly acceptsChildren: boolean;
  /** Named content places (`<ng-content select="[tc-card-title]">` is `title`). */
  readonly slots: readonly string[];
  /** Kit tokens the component reads (`--name`), shown read-only in the inspector. */
  readonly tokens: readonly string[];
}

/** The kit `Icon` glyphs (`GLYPHS` in `icon.ts`); `tools/tc-design` keeps the two in step. */
export const DESIGN_ICONS = [
  'check',
  'x',
  'minus',
  'chevron-right',
  'chevron-left',
  'chevron-down',
  'arrow-right',
  'arrow-up',
  'arrow-down',
  'alert',
  'inbox',
  'search',
  'plus',
  'settings',
  'github',
  'pin',
  'grid',
  'chat',
  'board',
  'chart',
  'stack',
  'play',
  'archive',
  'external',
  'copy',
  'link',
  'help',
  'offline',
  'calendar',
  'sliders',
  'pause',
  'stop',
  'refresh',
  'clock',
  'key',
  'lock',
  'question',
  'tier-light',
  'tier-standard',
  'tier-heavy',
  'bell',
  'bell-off',
  'share',
  'more',
  'eye-off',
  'add-square',
  'paperclip',
  'pencil',
  'server',
  'flag',
  'gauge',
  'decisions',
  'hourglass',
  'file',
  'image',
  'download',
] as const;
export type DesignIcon = (typeof DESIGN_ICONS)[number];

const TEXT: DesignPropSpec = { kind: 'text' };
const BOOL: DesignPropSpec = { kind: 'bool' };
const ICON: DesignPropSpec = { kind: 'enum', options: DESIGN_ICONS };
const enumOf = (...options: string[]): DesignPropSpec => ({ kind: 'enum', options });
const intIn = (min: number, max: number): DesignPropSpec => ({ kind: 'number', min, max, integer: true });
const NONE: readonly string[] = [];

export const DESIGN_COMPONENTS = {
  Button: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: {
      label: TEXT,
      variant: enumOf('primary', 'secondary', 'quiet', 'danger'),
      size: enumOf('sm', 'md'),
      icon: ICON,
      block: BOOL,
      loading: BOOL,
      off: BOOL,
      dot: BOOL,
    },
    tokens: [
      '--accent',
      '--accent-contrast',
      '--border-strong',
      '--r-md',
      '--fs-sm',
      '--control-h',
      '--space-4',
    ],
  },
  IconButton: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    // `label` is the accessible name; the button shows the glyph only.
    props: { icon: ICON, label: TEXT, dot: BOOL },
    tokens: ['--icon-button-size', '--r-md', '--hover'],
  },
  Icon: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { name: ICON, size: enumOf('sm', 'md', 'lg', 'xl'), label: TEXT },
    tokens: ['--icon-size'],
  },
  Chip: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { label: TEXT, tone: enumOf('neutral', 'accent', 'success', 'warning', 'danger'), dot: BOOL },
    tokens: ['--accent-soft', '--accent-text', '--chip-h', '--r-pill', '--fs-xs'],
  },
  CountBadge: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { count: intIn(0, 9999), label: TEXT },
    tokens: ['--accent', '--accent-contrast', '--count-h', '--r-pill'],
  },
  Card: {
    source: 'kit',
    acceptsChildren: true,
    slots: ['kind', 'number', 'title', 'meta', 'action'],
    props: { stamp: enumOf('positive', 'negative', 'neutral'), seal: TEXT, flush: BOOL, live: BOOL },
    tokens: ['--surface', '--border', '--r-surface', '--shadow-1', '--pad-card', '--live-edge'],
  },
  Callout: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: { tone: enumOf('neutral', 'success', 'warning', 'danger') },
    tokens: ['--warning-soft', '--warning-text', '--r-md', '--space-3'],
  },
  Banner: {
    source: 'kit',
    acceptsChildren: false,
    slots: ['icon', 'text', 'actions'],
    props: { tone: enumOf('warning', 'danger'), note: BOOL },
    tokens: ['--warning-soft', '--warning-text', '--border-w-strong'],
  },
  StatusCard: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: {
      tone: enumOf('neutral', 'success', 'warning', 'danger'),
      loading: BOOL,
      loadingLabel: TEXT,
      live: BOOL,
    },
    tokens: ['--surface', '--border', '--r-surface', '--pad-card', '--live-edge'],
  },
  StateBlock: {
    source: 'kit',
    acceptsChildren: false,
    slots: ['action'],
    props: {
      kind: enumOf('empty', 'error', 'loading'),
      title: TEXT,
      description: TEXT,
      compact: BOOL,
      icon: ICON,
      stamp: TEXT,
    },
    tokens: ['--text-2', '--font-display', '--space-6'],
  },
  Receipt: {
    source: 'kit',
    acceptsChildren: false,
    slots: ['verb', 'detail', 'meta'],
    props: { tone: enumOf('positive', 'negative', 'neutral', 'warning'), flush: BOOL },
    tokens: ['--stamp-size', '--success-text', '--text-2'],
  },
  Recommendation: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: { label: TEXT },
    tokens: ['--accent-soft', '--accent-text', '--r-md'],
  },
  PaperNote: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: {},
    tokens: ['--surface-2', '--shadow-2', '--card-tilt'],
  },
  Seal: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: {
      icon: ICON,
      label: TEXT,
      tone: enumOf('wax', 'ink'),
      ink: enumOf('success', 'warning', 'danger', 'neutral'),
    },
    tokens: [
      '--chip-h',
      '--accent-soft',
      '--accent-text',
      '--success-text',
      '--warning-text',
      '--danger-text',
      '--text-2',
      '--card-tilt',
      '--border-w',
    ],
  },
  TopBar: {
    source: 'kit',
    acceptsChildren: false,
    slots: ['leading', 'title', 'trailing'],
    props: { sticky: BOOL },
    tokens: ['--bg', '--border', '--z-chrome'],
  },
  List: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: { plain: BOOL, grid: BOOL },
    tokens: ['--surface', '--border', '--r-surface'],
  },
  ListHeading: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: {},
    tokens: ['--text-2', '--fs-xs', '--ls-caps'],
  },
  ListRow: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    // Rows never link out of the sandbox: `external` only draws the glyph.
    props: { label: TEXT, current: BOOL, disabled: BOOL, external: BOOL, muted: BOOL },
    tokens: ['--border', '--hover', '--space-3', '--pad-x'],
  },
  CheckRow: {
    source: 'kit',
    acceptsChildren: false,
    slots: ['title', 'detail'],
    props: { checked: BOOL, disabled: BOOL },
    tokens: ['--accent', '--border', '--space-3'],
  },
  Ledger: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: {},
    tokens: ['--ledger-label', '--border', '--space-2'],
  },
  LedgerRow: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: { label: TEXT },
    tokens: ['--text-2', '--fs-sm'],
  },
  Lane: {
    source: 'kit',
    acceptsChildren: true,
    slots: ['action'],
    props: { heading: TEXT, count: intIn(0, 9999) },
    tokens: ['--bg-sunken', '--r-md', '--lane-cell-h'],
  },
  Switch: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { on: BOOL, label: TEXT, off: BOOL, locked: BOOL },
    tokens: ['--switch-w', '--switch-h', '--switch-thumb', '--accent', '--r-pill'],
  },
  Stats: {
    source: 'kit',
    acceptsChildren: true,
    slots: NONE,
    props: { columns: intIn(1, 6) },
    tokens: ['--border', '--stat-min-w', '--space-4'],
  },
  Stat: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { label: TEXT, value: TEXT, sub: TEXT, tone: enumOf('neutral', 'success', 'danger'), icon: ICON },
    tokens: ['--font-display', '--fs-2xl', '--text-2', '--success-text'],
  },
  Meter: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { value: intIn(0, 1_000_000), max: intIn(1, 1_000_000) },
    tokens: ['--accent', '--bg-sunken', '--r-pill'],
  },
  LiveDot: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { tone: enumOf('accent', 'success'), depth: enumOf('soft', 'deep'), paused: BOOL },
    tokens: ['--accent', '--dot-size', '--dur-pulse'],
  },
  Spinner: {
    source: 'kit',
    acceptsChildren: false,
    slots: NONE,
    props: { size: enumOf('sm', 'lg') },
    tokens: ['--spinner-size', '--accent'],
  },
  // #781's graph node and the arrow between nodes, drawn from props alone.
  TeamGraphNode: {
    source: 'domain',
    acceptsChildren: false,
    slots: NONE,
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
    slots: NONE,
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
