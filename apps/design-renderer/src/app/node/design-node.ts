import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  Banner,
  Button,
  Callout,
  Card,
  CheckRow,
  Chip,
  CountBadge,
  Icon,
  IconButton,
  Lane,
  Ledger,
  LedgerRow,
  List,
  ListHeading,
  ListRow,
  LiveDot,
  Meter,
  PaperNote,
  Receipt,
  Recommendation,
  Seal,
  Spinner,
  Stat,
  StateBlock,
  Stats,
  StatusCard,
  Switch,
  TopBar,
  type IconName,
} from '@console/shared/ui';
import {
  DESIGN_SPACE_TOKENS,
  designChildrenOf,
  type DesignComponentNode,
  type DesignNode,
  type DesignSpaceToken,
} from '@shared/contracts';

// A static `type → kit component` map (addendum §2): no dynamic code, no innerHTML, text by interpolation only, no
// output bound, no link. Style bindings take values from the maps below, never a string of the document.

const SPACE = Object.fromEntries(DESIGN_SPACE_TOKENS.map((token) => [token, `var(--${token})`])) as Readonly<
  Record<DesignSpaceToken, string>
>;
const ALIGN: Readonly<Record<string, string>> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};
const JUSTIFY: Readonly<Record<string, string>> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
};

@Component({
  selector: 'tc-design-node',
  imports: [
    Banner,
    Button,
    Callout,
    Card,
    CheckRow,
    Chip,
    CountBadge,
    FormsModule,
    Icon,
    IconButton,
    Lane,
    Ledger,
    LedgerRow,
    List,
    ListHeading,
    ListRow,
    LiveDot,
    Meter,
    NgTemplateOutlet,
    PaperNote,
    Receipt,
    Recommendation,
    Seal,
    Spinner,
    Stat,
    StateBlock,
    Stats,
    StatusCard,
    Switch,
    TopBar,
  ],
  templateUrl: './design-node.html',
  styleUrl: './design-node.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'dn',
    '[class.dn--stack]': 'node().type === "stack"',
    '[class.dn--grid]': 'node().type === "grid"',
    '[class.dn--row]': 'layout()?.dir === "row"',
    '[class.dn--grow]': 'layout()?.grow === true',
    '[class.dn--surface]': 'layout()?.surface === "surface"',
    '[class.dn--sunken]': 'layout()?.surface === "sunken"',
    '[class.dn--night]': 'layout()?.surface === "night"',
    '[class.tc-night]': 'layout()?.surface === "night"',
    '[class.dn--hidden]': 'node().hidden === true',
    '[attr.data-node]': 'node().id',
    '[style.gap]': 'gap()',
    '[style.padding]': 'padding()',
    '[style.align-items]': 'align()',
    '[style.justify-content]': 'justify()',
    '[style.flex-wrap]': 'layout()?.wrap ? "wrap" : null',
    '[style.grid-template-columns]': 'columns()',
  },
})
export class DesignNodeView {
  readonly node = input.required<DesignNode>();
  /** The node whose text is being edited in place (Правка), or none. */
  readonly editingId = input<string | null>(null);

  protected readonly comp = computed(() => {
    const node = this.node();
    return node.type === 'component' ? node : null;
  });
  protected readonly textNode = computed(() => {
    const node = this.node();
    return node.type === 'text' ? node : null;
  });
  protected readonly slotNode = computed(() => {
    const node = this.node();
    return node.type === 'slot' ? node : null;
  });
  /** The layout of a stack or a grid, with the fields both share; `dir`/`justify`/`wrap` only on a stack. */
  protected readonly layout = computed(() => {
    const node = this.node();
    if (node.type === 'stack') return { ...node.layout, columns: null };
    if (node.type === 'grid') return { ...node.layout, dir: 'col', justify: null, wrap: false };
    return null;
  });
  protected readonly gap = computed(() => {
    const layout = this.layout();
    return layout === null ? null : SPACE[layout.gap];
  });
  protected readonly padding = computed(() => {
    const layout = this.layout();
    return layout === null ? null : SPACE[layout.pad];
  });
  protected readonly align = computed(() => {
    const layout = this.layout();
    return layout === null ? null : (ALIGN[layout.align] ?? null);
  });
  protected readonly justify = computed(() => {
    const layout = this.layout();
    return layout?.justify === null || layout === null ? null : (JUSTIFY[layout.justify] ?? null);
  });
  protected readonly columns = computed(() => {
    const node = this.node();
    return node.type === 'grid' ? node.layout.columns.map((fr) => `minmax(0, ${fr}fr)`).join(' ') : null;
  });

  /** Default content of a layout node or a component (its slots are drawn in their own places). */
  protected children(node: DesignNode): readonly DesignNode[] {
    return node.type === 'component' ? (node.children ?? []) : designChildrenOf(node);
  }

  protected slot(node: DesignComponentNode, name: string): readonly DesignNode[] {
    return node.slots?.[name] ?? [];
  }

  protected asNodes(list: unknown): readonly DesignNode[] {
    return list as readonly DesignNode[];
  }

  protected str(node: DesignComponentNode, key: string): string {
    const value = node.props[key];
    return typeof value === 'string' ? value : '';
  }

  protected num(node: DesignComponentNode, key: string, fallback: number): number {
    const value = node.props[key];
    return typeof value === 'number' ? value : fallback;
  }

  protected bool(node: DesignComponentNode, key: string): boolean {
    return node.props[key] === true;
  }

  /** An enum prop: the checked document guarantees it is on the kit's list; absent falls back to the kit default. */
  protected pick<T extends string>(node: DesignComponentNode, key: string, fallback: T): T {
    const value = node.props[key];
    return typeof value === 'string' && value !== '' ? (value as T) : fallback;
  }

  /** `DESIGN_ICONS` is a subset of the kit's glyphs (S1's registry spec), so a checked name is an `IconName`. */
  protected icon(node: DesignComponentNode, key: string): IconName | null {
    const value = node.props[key];
    return typeof value === 'string' && value !== '' ? (value as IconName) : null;
  }

  /** A wax seal needs a glyph (`check` when none is given); an ink seal is the word alone unless one is named. */
  protected sealIcon(node: DesignComponentNode): IconName | null {
    return this.icon(node, 'icon') ?? (node.props['tone'] === 'ink' ? null : 'check');
  }

  protected stampOf(node: DesignComponentNode): 'positive' | 'negative' | 'neutral' | null {
    const value = node.props['stamp'];
    return value === 'positive' || value === 'negative' || value === 'neutral' ? value : null;
  }

  protected countText(node: DesignComponentNode): string {
    const count = this.num(node, 'count', 0);
    return count > 99 ? '99+' : String(count);
  }

  protected chips(node: DesignComponentNode): string[] {
    return this.str(node, 'chips')
      .split(' ')
      .filter((chip) => chip !== '');
  }
}
