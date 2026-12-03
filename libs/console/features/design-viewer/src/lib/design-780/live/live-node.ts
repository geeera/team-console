import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  Banner,
  Button,
  Callout,
  Card,
  Chip,
  Icon,
  LiveDot,
  Meter,
  Stat,
  StateBlock,
  Stats,
  Switch,
  type IconName,
} from '@console/shared/ui';
import type { ComponentNode, DesignNode, PropValue, StackNode } from './design-doc';
import { nodeLabel } from './design-ops';
import { LiveSession } from './live-session';

// #780 «Живые блоки»: the renderer. A static `type → kit component` map (spec addendum §2): no dynamic code, no
// innerHTML, text by interpolation only. Each block's host is the auto-layout item, so selection, hover, drag and
// the comment pin live on the host. Kit controls inside never act: pointer events go to the block, not the control.

const SPACE: Readonly<Record<string, string>> = {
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
  selector: 'tc-live-node',
  imports: [
    Banner,
    Button,
    Callout,
    Card,
    Chip,
    FormsModule,
    Icon,
    LiveDot,
    Meter,
    Stat,
    StateBlock,
    Stats,
    Switch,
  ],
  templateUrl: './live-node.html',
  styleUrl: './live-node.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'ln',
    '[class.ln--stack]': 'node().type === "stack"',
    '[class.ln--row]': 'stackNode()?.layout.dir === "row"',
    '[class.ln--grow]': 'stackNode()?.layout.grow === true',
    '[class.ln--night]': 'stackNode()?.layout.surface === "night"',
    '[class.ln--surface]': 'stackNode()?.layout.surface === "surface"',
    '[class.ln--sunken]': 'stackNode()?.layout.surface === "sunken"',
    '[class.ln--hidden]': 'node().hidden === true',
    '[class.ln--hidden-edit]': 'node().hidden === true && session.editable()',
    '[class.ln--selectable]': 'session.editable() || session.selectedId() !== null',
    '[class.ln--hover]': 'session.hoverId() === node().id && session.selectedId() !== node().id',
    '[class.ln--selected]': 'session.selectedId() === node().id',
    '[class.ln--dragging]': 'session.dragId() === node().id',
    '[class.ln--drop-before]': 'session.dropTarget()?.id === node().id && !session.dropTarget()?.after',
    '[class.ln--drop-after]':
      'session.dropTarget()?.id === node().id && session.dropTarget()?.after === true',
    '[class.ln--in-row]': 'parentDir() === "row"',
    '[style.gap]': 'stackGap()',
    '[style.padding]': 'stackPad()',
    '[style.align-items]': 'stackAlign()',
    '[style.justify-content]': 'stackJustify()',
    '[style.flex-wrap]': 'stackNode()?.layout.wrap ? "wrap" : null',
    '[attr.data-node]': 'node().id',
    '[attr.draggable]': 'canDrag() ? "true" : null',
    '(click)': 'onClick($event)',
    '(mouseover)': 'onHover($event)',
    '(dblclick)': 'onDouble($event)',
    '(dragstart)': 'onDragStart($event)',
    '(dragover)': 'onDragOver($event)',
    '(drop)': 'onDrop($event)',
    '(dragend)': 'onDragEnd()',
  },
})
export class LiveNode {
  readonly node = input.required<DesignNode>();
  readonly parentDir = input<'row' | 'col' | null>(null);
  readonly hasParent = input(false);

  protected readonly session = inject(LiveSession);
  private readonly injector = inject(Injector);
  private readonly editor = viewChild<ElementRef<HTMLElement>>('editor');

  protected readonly stackNode = computed(() => {
    const node = this.node();
    return node.type === 'stack' ? node : null;
  });
  protected readonly comp = computed(() => {
    const node = this.node();
    return node.type === 'component' ? node : null;
  });
  protected readonly stackGap = computed(() => this.layoutValue('gap'));
  protected readonly stackPad = computed(() => this.layoutValue('pad'));
  protected readonly stackAlign = computed(() => {
    const stack = this.stackNode();
    return stack === null ? null : (ALIGN[stack.layout.align] ?? null);
  });
  protected readonly stackJustify = computed(() => {
    const stack = this.stackNode();
    return stack === null ? null : (JUSTIFY[stack.layout.justify] ?? null);
  });
  protected readonly canDrag = computed(() => this.session.editable() && this.hasParent());
  protected readonly comments = computed(() => this.session.commentsFor(this.node().id));
  protected readonly isEditingText = computed(() => this.session.editingTextId() === this.node().id);

  private layoutValue(key: 'gap' | 'pad'): string | null {
    const stack = this.stackNode();
    return stack === null ? null : (SPACE[stack.layout[key]] ?? null);
  }

  protected str(node: ComponentNode, key: string): string {
    const value = node.props[key];
    return typeof value === 'string' ? value : value === undefined ? '' : String(value);
  }

  protected num(node: ComponentNode, key: string): number {
    const value = node.props[key];
    return typeof value === 'number' ? value : Number(value ?? 0);
  }

  protected bool(node: ComponentNode, key: string): boolean {
    return node.props[key] === true;
  }

  protected icon(node: ComponentNode): IconName | null {
    const value = node.props['icon'];
    return typeof value === 'string' && value !== '' ? (value as IconName) : null;
  }

  protected asAny<T>(value: PropValue): T {
    return value as T;
  }

  protected chips(node: ComponentNode): string[] {
    return this.str(node, 'chips')
      .split(' ')
      .filter((chip) => chip !== '');
  }

  protected children(node: DesignNode): readonly DesignNode[] {
    return node.type === 'text' ? [] : (node.children ?? []);
  }

  protected childDir(): 'row' | 'col' | null {
    return this.stackNode()?.layout.dir ?? null;
  }

  protected label(node: DesignNode): string {
    return nodeLabel(node);
  }

  protected statSelected(id: string): boolean {
    return this.session.selectedId() === id;
  }

  protected selectChild(event: Event, child: DesignNode): void {
    if (!this.session.selectable()) {
      return;
    }
    event.stopPropagation();
    this.session.selectedId.set(child.id);
  }

  protected onClick(event: MouseEvent): void {
    if (!this.session.selectable()) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    this.session.selectedId.set(this.node().id);
  }

  protected onHover(event: MouseEvent): void {
    if (!this.session.editable()) {
      return;
    }
    event.stopPropagation();
    this.session.hoverId.set(this.node().id);
  }

  protected onDouble(event: MouseEvent): void {
    const node = this.node();
    if (!this.session.editable() || node.type !== 'text') {
      return;
    }
    event.stopPropagation();
    this.session.editingTextId.set(node.id);
    afterNextRender(
      () => {
        const element = this.editor()?.nativeElement;
        if (element !== undefined) {
          element.focus();
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      },
      { injector: this.injector },
    );
  }

  protected commitText(event: Event): void {
    const element = event.target as HTMLElement;
    this.session.setText(this.node().id, element.textContent ?? '');
    this.session.editingTextId.set(null);
  }

  protected onTextKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      (event.target as HTMLElement).blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const node = this.node();
      (event.target as HTMLElement).textContent = node.type === 'text' ? node.text : '';
      this.session.editingTextId.set(null);
    }
  }

  protected onDragStart(event: DragEvent): void {
    if (!this.canDrag()) {
      return;
    }
    event.stopPropagation();
    event.dataTransfer?.setData('text/plain', this.node().id);
    this.session.dragId.set(this.node().id);
    this.session.selectedId.set(this.node().id);
  }

  protected onDragOver(event: DragEvent): void {
    const dragged = this.session.dragId();
    if (dragged === null || dragged === this.node().id || !this.hasParent()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const after =
      this.parentDir() === 'row'
        ? event.clientX > box.left + box.width / 2
        : event.clientY > box.top + box.height / 2;
    this.session.dropTarget.set({ id: this.node().id, after });
  }

  protected onDrop(event: DragEvent): void {
    const dragged = this.session.dragId();
    const target = this.session.dropTarget();
    if (dragged === null || target === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.session.moveTo(dragged, target.id, target.after);
    this.onDragEnd();
  }

  protected onDragEnd(): void {
    this.session.dragId.set(null);
    this.session.dropTarget.set(null);
  }

  protected isStack(node: DesignNode): node is StackNode {
    return node.type === 'stack';
  }
}
