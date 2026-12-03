import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Icon } from '@console/shared/ui';
import type { Lang } from '../canvas.model';
import {
  DEVICE_SIZE,
  specOf,
  type DesignDevice,
  type DesignDoc,
  type PropSpec,
  type PropValue,
  type SpaceToken,
  type StackLayout,
} from './design-doc';
import { childrenOf, findPath, nodeKind, nodeLabel } from './design-ops';
import { LiveNode } from './live-node';
import { LiveSession } from './live-session';

// #780 «Живые блоки»: Правка of one frame (spec addendum §3). Layers on the left, the live frame in the middle, the
// inspector on the right; on the phone the frame and a read-only sheet. Every change goes through LiveSession as an op.

export type EditorStart = 'editing' | 'composing' | 'sent' | 'applied';

const SPACES: readonly SpaceToken[] = [
  'space-0',
  'space-1',
  'space-2',
  'space-3',
  'space-4',
  'space-6',
  'space-8',
  'space-10',
];

@Component({
  selector: 'tc-live-editor',
  imports: [Icon, LiveNode],
  providers: [LiveSession],
  templateUrl: './live-editor.html',
  styleUrl: './live-editor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'le',
    '[class.le--phone]': 'device() === "phone"',
    '[attr.lang]': 'lang()',
    role: 'dialog',
    '[attr.aria-label]': 'session.t("editingFrame") + ": " + doc().title',
    '(keydown)': 'onKey($event)',
  },
})
export class LiveEditor {
  readonly doc = input.required<DesignDoc>();
  readonly device = input<DesignDevice>('mac');
  readonly lang = input<Lang>('ru');
  readonly initialSelect = input<string | null>(null);
  readonly start = input<EditorStart>('editing');
  /** Plays a few owner edits on open, so a still shows the edit count, a draft text and comments. */
  readonly withSampleEdits = input(false);
  readonly closed = output<void>();

  protected readonly session = inject(LiveSession);
  private readonly destroyRef = inject(DestroyRef);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly commentBox = viewChild<ElementRef<HTMLTextAreaElement>>('commentBox');

  protected readonly frameDevice = signal<DesignDevice>('mac');
  protected readonly stageSize = signal({ w: 800, h: 600 });
  protected readonly zoomMode = signal<'fit' | 'full'>('fit');
  protected readonly note = signal('');
  protected readonly commentDraft = signal('');
  protected readonly spaces = SPACES;

  protected readonly frame = computed(() => {
    const doc = this.doc();
    const wanted = this.device() === 'phone' ? 'phone' : this.frameDevice();
    return doc.frames.find((item) => item.device === wanted) ?? doc.frames[0];
  });
  protected readonly live = computed(() => this.session.frame());
  protected readonly size = computed(() => DEVICE_SIZE[this.frame()?.device ?? 'mac']);
  protected readonly scale = computed(() => {
    if (this.zoomMode() === 'full') {
      return 1;
    }
    const { w, h } = this.stageSize();
    const size = this.size();
    const pad = this.device() === 'phone' ? 16 : 64;
    const fitH = this.device() === 'phone' ? Number.POSITIVE_INFINITY : (h - pad) / size.h;
    return Math.min(1, (w - pad) / size.w, fitH);
  });
  protected readonly isEditable = computed(
    () => this.device() === 'mac' && this.session.revision().kind !== 'sent',
  );
  protected readonly selected = computed(() => this.session.selected());
  protected readonly selectedComments = computed(() => {
    const id = this.session.selectedId();
    return this.session.comments().filter((comment) => comment.nodeId === id);
  });
  protected readonly propSpecs = computed<readonly PropSpec[]>(() => {
    const node = this.selected()?.node;
    return node?.type === 'component' ? specOf(node.component).props : [];
  });
  protected readonly tokens = computed<readonly string[]>(() => {
    const node = this.selected()?.node;
    if (node === undefined) {
      return [];
    }
    if (node.type === 'component') {
      return specOf(node.component).tokens;
    }
    if (node.type === 'text') {
      return [`--${node.color}`, node.style.startsWith('display') ? '--font-display' : '--font-body'];
    }
    return [
      `--${node.layout.gap}`,
      `--${node.layout.pad}`,
      node.layout.surface === 'night' ? '--night-bg' : '--bg',
    ];
  });
  protected readonly frameComments = computed(() =>
    this.session.comments().map((comment) => {
      const frame = this.live();
      const node = frame === null ? undefined : findPath(frame, comment.nodeId)?.node;
      return { ...comment, target: node === undefined ? comment.nodeId : nodeLabel(node) };
    }),
  );

  constructor() {
    effect(() => {
      const frame = this.frame();
      const editable = this.isEditable();
      untracked(() => {
        if (frame !== undefined) {
          this.session.load(frame, editable);
        }
      });
    });
    effect(() => this.session.lang.set(this.lang()));
    this.session.selectable.set(true);
    afterNextRender(() => {
      const element = this.stage()?.nativeElement;
      if (element !== undefined) {
        const observer = new ResizeObserver(([entry]) => {
          if (entry !== undefined) {
            this.stageSize.set({ w: entry.contentRect.width, h: entry.contentRect.height });
          }
        });
        observer.observe(element);
        this.stageSize.set({ w: element.clientWidth, h: element.clientHeight });
        this.destroyRef.onDestroy(() => observer.disconnect());
      }
      this.prepare();
    });
  }

  private prepare(): void {
    const frame = this.session.frame();
    if (frame === null) {
      return;
    }
    if (this.withSampleEdits()) {
      this.playSampleEdits();
    }
    const select = this.initialSelect();
    if (select !== null) {
      this.session.selectedId.set(select);
    } else if (this.device() === 'phone') {
      const first = this.session
        .flat()
        .find((item) => item.node.type === 'component' && item.node.component === 'Button');
      this.session.selectedId.set(first?.node.id ?? null);
    }
    switch (this.start()) {
      case 'composing':
        this.session.revision.set({ kind: 'composing' });
        break;
      case 'sent':
        this.session.revision.set({ kind: 'sent', count: this.session.changeCount() });
        break;
      case 'applied':
        this.session.markApplied();
        break;
      default:
        break;
    }
  }

  /** A believable round of owner edits on the #781 page (by layer name, so the sample survives id changes). */
  private playSampleEdits(): void {
    const byText = (text: string): string | null =>
      this.session.flat().find((item) => item.node.type === 'text' && item.node.text.startsWith(text))?.node
        .id ?? null;
    const byLabel = (label: string): string | null =>
      this.session.flat().find((item) => item.node.type === 'component' && item.node.props['label'] === label)
        ?.node.id ?? null;
    const sub = byText('Разработчики работают');
    if (sub !== null) {
      this.session.setText(
        sub,
        'Работают двое разработчиков, ещё одна задача ждёт раннера. Обновлено только что',
      );
    }
    const merged = byLabel('Влито');
    if (merged !== null) {
      this.session.move(merged, -3);
    }
    const queue = byLabel('В очереди');
    if (queue !== null) {
      this.session.setProp(queue, 'tone', 'danger');
    }
    const stop = byLabel('Остановить');
    if (stop !== null) {
      this.session.setProp(stop, 'variant', 'danger');
      this.session.addComment(stop, 'Стоп должен спрашивать подтверждение — как в #1042.');
    }
    const helpers = this.session
      .flat()
      .find((item) => item.node.type === 'component' && item.node.component === 'Callout');
    if (helpers !== undefined) {
      this.session.toggleHidden(helpers.node.id);
    }
    const graph = this.session
      .flat()
      .find((item) => item.node.type === 'stack' && item.node.layout.surface === 'night');
    if (graph !== undefined) {
      this.session.addComment(graph.node.id, 'Схему сделать выше, узлы крупнее — это главное на странице.');
    }
    if (stop !== null && this.initialSelect() === null) {
      this.session.selectedId.set(stop);
    }
  }

  // ───────────── template helpers ─────────────

  protected label(id: string): string {
    const frame = this.live();
    const node = frame === null ? undefined : findPath(frame, id)?.node;
    return node === undefined ? '' : nodeLabel(node);
  }

  protected kindOf = nodeKind;
  protected labelOf = nodeLabel;

  protected propValue(key: string): PropValue {
    const node = this.selected()?.node;
    return node?.type === 'component' ? (node.props[key] ?? '') : '';
  }

  protected layoutValue(key: keyof StackLayout): string | boolean {
    const node = this.selected()?.node;
    return node?.type === 'stack' ? node.layout[key] : '';
  }

  protected setProp(spec: PropSpec, raw: string | boolean): void {
    const id = this.session.selectedId();
    if (id === null) {
      return;
    }
    const value: PropValue = spec.kind === 'number' ? Number(raw) : raw;
    this.session.setProp(id, spec.key, value);
  }

  protected setLayout(key: keyof StackLayout, value: string | boolean): void {
    const id = this.session.selectedId();
    if (id !== null) {
      this.session.setLayout(id, key, value);
    }
  }

  protected inputValue(event: Event): string {
    return (event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected selectLayer(id: string): void {
    this.session.selectedId.set(id);
  }

  protected hasChildren(id: string): boolean {
    const frame = this.live();
    const node = frame === null ? undefined : findPath(frame, id)?.node;
    return node !== undefined && childrenOf(node).length > 0;
  }

  protected addComment(): void {
    const id = this.session.selectedId();
    if (id !== null) {
      this.session.addComment(id, this.commentDraft());
      this.commentDraft.set('');
    }
  }

  protected openSave(): void {
    this.session.revision.set({ kind: 'composing' });
  }

  protected cancelSave(): void {
    this.session.revision.set({ kind: 'none' });
  }

  protected send(): void {
    this.session.send();
  }

  protected switchDevice(device: DesignDevice): void {
    this.frameDevice.set(device);
    this.session.selectedId.set(null);
  }

  protected onStageClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      this.session.selectedId.set(null);
    }
  }

  protected onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable]') !== null) {
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    const id = this.session.selectedId();
    if (mod && event.key.toLowerCase() === 'z') {
      if (event.shiftKey) {
        this.session.redo();
      } else {
        this.session.undo();
      }
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && id !== null) {
      this.session.move(id, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      this.session.selectStep(event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Escape') {
      if (this.session.revision().kind === 'composing') {
        this.cancelSave();
      } else if (id === null) {
        this.closed.emit();
      } else {
        this.session.selectParent();
      }
    } else if (event.key === 'Enter' && id !== null) {
      this.session.selectFirstChild();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && id !== null) {
      this.session.remove(id);
    } else if ((event.key === 'h' || event.key === 'H') && id !== null) {
      this.session.toggleHidden(id);
    } else if ((event.key === 'c' || event.key === 'C') && id !== null) {
      queueMicrotask(() => this.commentBox()?.nativeElement.focus());
    } else {
      return;
    }
    event.preventDefault();
  }
}
