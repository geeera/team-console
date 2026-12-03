import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  Banner,
  Button,
  Callout,
  Card,
  Chip,
  LiveDot,
  Meter,
  Stat,
  StateBlock,
  Stats,
} from '@console/shared/ui';
import type { ComponentNode, DesignNode, SpaceToken } from '../doc/design-doc';

// A static `type → kit component` map (addendum §2): no dynamic code, no innerHTML, text by interpolation only.
// Style bindings take values from the maps below, never a string of the document.

const SPACE: Readonly<Record<SpaceToken, string>> = {
  'space-0': 'var(--space-0)',
  'space-1': 'var(--space-1)',
  'space-2': 'var(--space-2)',
  'space-3': 'var(--space-3)',
  'space-4': 'var(--space-4)',
  'space-6': 'var(--space-6)',
  'space-8': 'var(--space-8)',
  'space-10': 'var(--space-10)',
};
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
  imports: [Banner, Button, Callout, Card, Chip, LiveDot, Meter, Stat, StateBlock, Stats],
  templateUrl: './design-node.html',
  styleUrl: './design-node.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'dn',
    '[class.dn--stack]': 'node().type === "stack"',
    '[class.dn--grid]': 'node().type === "grid"',
    '[class.dn--row]': 'node().type === "stack" && layoutDir() === "row"',
    '[class.dn--fill]': 'fills()',
    '[class.dn--surface]': 'surface() === "surface"',
    '[class.dn--sunken]': 'surface() === "sunken"',
    '[class.dn--bg]': 'surface() === "bg"',
    '[class.dn--hidden]': 'node().hidden === true',
    '[attr.data-node]': 'node().id',
    '[style.gap]': 'gap()',
    '[style.padding]': 'padding()',
    '[style.align-items]': 'align()',
    '[style.justify-content]': 'justify()',
    '[style.flex-wrap]': 'wraps() ? "wrap" : null',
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
  protected readonly layoutDir = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? node.layout.dir : null;
  });
  protected readonly surface = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? (node.surface?.bg ?? 'none') : 'none';
  });
  protected readonly fills = computed(() => {
    const node = this.node();
    return node.type === 'stack' && node.layout.width === 'fill';
  });
  protected readonly wraps = computed(() => {
    const node = this.node();
    return node.type === 'stack' && node.layout.wrap === true;
  });
  protected readonly gap = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? SPACE[node.layout.gap] : node.type === 'grid' ? SPACE[node.gap] : null;
  });
  protected readonly padding = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? node.layout.pad.map((token) => SPACE[token]).join(' ') : null;
  });
  protected readonly align = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? (ALIGN[node.layout.align] ?? null) : null;
  });
  protected readonly justify = computed(() => {
    const node = this.node();
    return node.type === 'stack' && node.layout.justify !== undefined
      ? (JUSTIFY[node.layout.justify] ?? null)
      : null;
  });
  protected readonly columns = computed(() => {
    const node = this.node();
    return node.type === 'grid' ? node.columns.map((fr) => `minmax(0, ${fr}fr)`).join(' ') : null;
  });

  protected children(node: DesignNode): readonly DesignNode[] {
    if (node.type === 'stack' || node.type === 'grid') return node.children;
    if (node.type === 'component') return node.children ?? [];
    return [];
  }

  protected str(node: ComponentNode, key: string): string {
    const value = node.props[key];
    return typeof value === 'string' ? value : '';
  }

  protected num(node: ComponentNode, key: string, fallback: number): number {
    const value = node.props[key];
    return typeof value === 'number' ? value : fallback;
  }

  protected bool(node: ComponentNode, key: string): boolean {
    return node.props[key] === true;
  }

  /** An enum prop: the checked document guarantees it is on the kit's list; absent falls back to the kit default. */
  protected pick<T extends string>(node: ComponentNode, key: string, fallback: T): T {
    const value = node.props[key];
    return typeof value === 'string' && value !== '' ? (value as T) : fallback;
  }

  protected stampOf(node: ComponentNode): 'positive' | 'negative' | 'neutral' | null {
    const value = node.props['stamp'];
    return value === 'positive' || value === 'negative' || value === 'neutral' ? value : null;
  }
}
