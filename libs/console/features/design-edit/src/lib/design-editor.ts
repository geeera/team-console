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
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
  DesignBoardStore,
  DesignRevisionsStore,
  type DesignRevisionFailure,
} from '@console/entities/design-board';
import { DesignRendererFrame, type DesignTextEdit } from '@console/entities/design';
import { TranslocoService } from '@console/shared/i18n';
import {
  Button,
  ConfirmFailure,
  Icon,
  isPhoneSignal,
  ModalLayer,
  NumberInput,
  numberInputValueOf,
  Select,
  Sheet,
  Switch,
  type SelectOption,
} from '@console/shared/ui';
import {
  DESIGN_ALIGNS,
  DESIGN_JUSTIFIES,
  DESIGN_REVISION_COMMENT_MAX,
  DESIGN_REVISION_NOTE_MAX,
  DESIGN_SPACE_TOKENS,
  DESIGN_STACK_DIRS,
  DESIGN_SURFACES,
  applyDesignOps,
  designComponentSpecOf,
  designFrameSize,
  designNodeRefOf,
  replayDesignOps,
  type DesignNode,
  type DesignNodeBox,
  type DesignOp,
  type DesignPropSpec,
  type DesignTheme,
} from '@shared/contracts';
import { DesignEditSession, type LayerRow } from './edit-session';
import { commentWords, factWords, nodeWords, type Translate } from './revision-words';

/** A layout member the inspector edits, with the token list it picks from (`null`: true or false). */
interface LayoutControl {
  readonly key: 'dir' | 'gap' | 'pad' | 'align' | 'justify' | 'wrap' | 'grow' | 'surface';
  readonly options: readonly string[] | null;
}

const STACK_CONTROLS: readonly LayoutControl[] = [
  { key: 'dir', options: DESIGN_STACK_DIRS },
  { key: 'gap', options: DESIGN_SPACE_TOKENS },
  { key: 'pad', options: DESIGN_SPACE_TOKENS },
  { key: 'align', options: DESIGN_ALIGNS },
  { key: 'justify', options: DESIGN_JUSTIFIES },
  { key: 'surface', options: DESIGN_SURFACES },
  { key: 'wrap', options: null },
  { key: 'grow', options: null },
];
const GRID_CONTROLS = STACK_CONTROLS.filter((control) => !['dir', 'justify', 'wrap'].includes(control.key));
const SHORT_SHA = 7;
let nextEditorId = 0;

/**
 * Правка of one live frame (#1171, #780 S6; addendum §3–§7): the layers as an ARIA tree, the frame drawn by the
 * sandboxed renderer with selection, hover and drop lines from its node boxes, and an inspector whose controls are
 * the registry's types and token lists only (tokens read-only). Every change is an op of `DesignEditSession`; «Сохранить
 * как правку» sends them with the comments as one revision, listed in the owner's words first.
 *
 * On the phone (addendum §0 Q8) the frame is looked at, blocks selected and commented; nothing else changes. While a
 * revision waits for the designer the frame is read-only (L6); its answer shows as «Применено» or «Есть вопрос» (L7);
 * a newer head shows what no longer applies (L8).
 */
@Component({
  selector: 'tc-design-editor',
  imports: [Button, DesignRendererFrame, FormsModule, Icon, NumberInput, Select, Switch],
  providers: [DesignEditSession],
  // A full-screen layer over the shell (#1315): modal, so the hidden shell is out of the Tab order and the AT tree.
  hostDirectives: [ModalLayer],
  templateUrl: './design-editor.html',
  styleUrl: './design-editor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'de',
    '[class.de--phone]': 'isPhone()',
    '[attr.aria-labelledby]': 'titleId',
    '(keydown)': 'onKey($event)',
  },
})
export class DesignEditor {
  readonly slug = input.required<string>();
  readonly issue = input.required<number>();
  readonly frameId = input.required<string>();
  readonly theme = input<DesignTheme>('light');
  /** A member of the project's account looks and selects only (#1173); the Worker's 403 stays the backstop. */
  readonly canWrite = input(true);
  readonly closed = output();

  protected readonly titleId = `de-title-${nextEditorId++}`;
  protected readonly session = inject(DesignEditSession);
  private readonly board = inject(DesignBoardStore);
  protected readonly revisions = inject(DesignRevisionsStore);
  private readonly transloco = inject(TranslocoService);
  private readonly sheet = inject(Sheet);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  protected readonly isPhone = isPhoneSignal();
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  protected readonly boxes = signal<readonly DesignNodeBox[]>([]);
  protected readonly stageWidth = signal(0);
  protected readonly announcement = signal('');
  protected readonly commentDraft = signal('');
  protected readonly dragId = signal<string | null>(null);
  protected readonly dropTarget = signal<{ readonly id: string; readonly after: boolean } | null>(null);

  private readonly live = computed(() => {
    const state = this.board.liveDocOf(this.slug(), this.issue())();
    return state.kind === 'ready' ? state.doc : null;
  });
  protected readonly latest = this.revisions.latest;
  /** L6: a revision waits for the designer, so nothing changes until it is answered or withdrawn. */
  protected readonly isWaiting = computed(() => this.latest()?.state === 'open');
  protected readonly canEdit = computed(() => this.canWrite() && !this.isPhone() && !this.isWaiting());
  protected readonly canComment = computed(() => this.canWrite() && !this.isWaiting());
  protected readonly size = computed(() => {
    const frame = this.session.frame();
    return frame === null ? { w: 1440, h: 900 } : designFrameSize(frame.device);
  });
  protected readonly scale = computed(() => {
    const width = this.stageWidth();
    return width <= 0 ? 1 : Math.min(1, width / this.size().w);
  });
  protected readonly boxOf = computed(() => new Map(this.boxes().map((box) => [box.id, box])));
  protected readonly selectedNode = computed(() => this.session.selected()?.node ?? null);
  protected readonly frameComments = computed(() => {
    const id = this.session.selectedId() ?? this.frameId();
    return this.session.comments().filter((comment) => comment.target === id);
  });

  /** The waiting or answered revision in the owner's words: from its ops when they fit the head on screen. */
  protected readonly latestWords = computed(() => {
    const revision = this.latest();
    const live = this.live();
    const doc = this.session.doc();
    if (revision === null || live === null || doc === null) return [];
    this.lang();
    if (revision.baseSha === live.sha) {
      const result = applyDesignOps(doc, revision.ops);
      if (result.ok) {
        return [
          ...result.facts.map((fact) => factWords(fact, this.t)),
          ...revision.comments.map((comment) => commentWords(comment, doc, this.t)),
        ];
      }
    }
    return revision.words;
  });
  /** L8 for a revision sent against an older head: how many of its ops no longer fit. */
  protected readonly latestNotApplied = computed(() => {
    const revision = this.latest();
    const live = this.live();
    const doc = this.session.doc();
    if (revision === null || live === null || doc === null || revision.baseSha === live.sha) return 0;
    return replayDesignOps(doc, revision.ops).failed.length;
  });
  protected readonly shortCommit = computed(() => this.latest()?.outcomeCommit?.slice(0, SHORT_SHA) ?? '');

  protected readonly t: Translate = (key, params) => this.transloco.translate(key, params);

  constructor() {
    effect(() => {
      const live = this.live();
      const frameId = this.frameId();
      untracked(() => {
        if (live === null) return;
        if (this.session.frame() === null) {
          this.session.open(live.document, frameId, live.round, live.sha);
        } else if (live.sha !== this.session.baseSha()) {
          this.session.rebase(live.document, live.round, live.sha);
        }
      });
    });
    effect(() => {
      const slug = this.slug();
      const issue = this.issue();
      // A member may not read revisions (403): the board and the frame are all it gets.
      if (!this.canWrite()) return;
      untracked(() => void this.revisions.load(slug, issue));
    });
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const element = this.stage()?.nativeElement;
      if (element === undefined || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => this.stageWidth.set(entry?.contentRect.width ?? 0));
      observer.observe(element);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  // ───────────── reading ─────────────

  protected nameOf(node: DesignNode): string {
    this.lang();
    return nodeWords(designNodeRefOf(node), this.t);
  }

  protected layerLabel(row: LayerRow): string {
    const name = this.nameOf(row.node);
    return row.position === null
      ? name
      : this.t('designEdit.layer', { node: name, pos: row.position, count: row.siblings });
  }

  protected propsOf(node: DesignNode): readonly (readonly [string, DesignPropSpec])[] {
    return node.type === 'component' ? Object.entries(designComponentSpecOf(node.component).props) : [];
  }

  protected propValue(node: DesignNode, key: string): string {
    if (node.type !== 'component') return '';
    const value = node.props[key];
    return value === undefined ? '' : String(value);
  }

  /** An enum prop's choices: the registry's default first (`''`), then its values as they are spelled. */
  protected enumOptions(spec: DesignPropSpec): readonly SelectOption[] {
    const values = spec.kind === 'enum' ? spec.options : [];
    return [
      { value: '', label: this.t('designEdit.default') },
      ...values.map((option) => ({ value: option, label: option })),
    ];
  }

  protected layoutOptions(options: readonly string[]): readonly SelectOption[] {
    return options.map((option) => ({ value: option, label: option }));
  }

  protected layoutControls(node: DesignNode): readonly LayoutControl[] {
    if (node.type === 'stack') return STACK_CONTROLS;
    return node.type === 'grid' ? GRID_CONTROLS : [];
  }

  protected layoutValue(node: DesignNode, key: LayoutControl['key']): string {
    if (node.type !== 'stack' && node.type !== 'grid') return '';
    return String((node.layout as unknown as Record<string, unknown>)[key] ?? '');
  }

  /** The kit tokens the block reads, shown read-only (addendum §3.2). */
  protected tokensOf(node: DesignNode): readonly string[] {
    switch (node.type) {
      case 'component':
        return designComponentSpecOf(node.component).tokens;
      case 'stack':
      case 'grid':
        return [`--${node.layout.gap}`, `--${node.layout.pad}`];
      case 'text':
        return [`--${node.color}`];
      case 'slot':
        return [];
    }
  }

  protected isRowHidden(row: LayerRow): boolean {
    return row.node.hidden === true;
  }

  // ───────────── editing ─────────────

  protected apply(op: DesignOp): void {
    if (!this.canEdit()) return;
    this.say(this.session.apply(op) ? this.lastFactWords() : this.t('designEdit.announceRefused'));
  }

  protected setProp(node: DesignNode, key: string, spec: DesignPropSpec, raw: string | boolean): void {
    let value: string | number | boolean | null;
    if (spec.kind === 'bool') value = raw === true;
    else if (raw === '') value = null;
    else value = spec.kind === 'number' ? Number(raw) : String(raw);
    if (spec.kind === 'number' && value !== null && !Number.isFinite(value)) return;
    if (value === (node.type === 'component' ? (node.props[key] ?? null) : null)) return;
    this.apply({ op: 'setProp', id: node.id, key, value });
  }

  /** A number prop that is not an integer has no grid: a step this fine never calls a typed value off it. */
  protected readonly anyStep = 0.0001;
  protected readonly numberOf = numberInputValueOf;
  /** What a number field reads while it is edited, by node and prop; applied once, as a native `change` was. */
  private readonly typedNumbers = new Map<string, number | null>();

  protected readNumber(node: DesignNode, key: string, read: number | null): void {
    this.typedNumbers.set(`${node.id} ${key}`, read);
  }

  /** On blur or Enter: one op (and one undo step) per edit, never one per keystroke or ↑/↓ press. */
  protected commitNumber(node: DesignNode, key: string, spec: DesignPropSpec): void {
    const id = `${node.id} ${key}`;
    if (!this.typedNumbers.has(id)) return;
    const read = this.typedNumbers.get(id) ?? null;
    this.typedNumbers.delete(id);
    this.setProp(node, key, spec, read === null ? '' : String(read));
  }

  protected setLayout(node: DesignNode, control: LayoutControl, raw: string | boolean): void {
    const value = control.options === null ? raw === true : String(raw);
    if (String(value) === this.layoutValue(node, control.key)) return;
    this.apply({ op: 'setLayout', id: node.id, key: control.key, value });
  }

  protected setText(id: string, text: string): void {
    const node = this.session.layers().find((row) => row.node.id === id)?.node;
    if (node?.type === 'text' && node.text !== text) this.apply({ op: 'setText', id, text });
  }

  protected onTextEdited(edit: DesignTextEdit): void {
    this.setText(edit.id, edit.text);
  }

  protected toggleHidden(node: DesignNode): void {
    this.apply({ op: 'hide', id: node.id, hidden: node.hidden !== true });
  }

  protected remove(node: DesignNode): void {
    const parent = this.session.selected()?.parentId ?? null;
    this.apply({ op: 'delete', id: node.id });
    this.session.selectedId.set(parent);
  }

  protected move(id: string, delta: -1 | 1): void {
    if (!this.canEdit()) return;
    if (this.session.moveBy(id, delta)) {
      const row = this.session.layers().find((item) => item.node.id === id);
      this.say(this.t('designEdit.announceMoved', { to: row?.position ?? 0, count: row?.siblings ?? 0 }));
    }
  }

  protected undo(): void {
    if (this.session.undo() !== null) this.say(this.t('designEdit.undo'));
  }

  protected redo(): void {
    if (this.session.redo() !== null) this.say(this.lastFactWords());
  }

  protected addComment(): void {
    const target = this.session.selectedId() ?? this.frameId();
    if (this.canComment() && this.session.addComment(target, this.commentDraft())) this.commentDraft.set('');
  }

  // ───────────── selection and drag ─────────────

  protected select(id: string | null): void {
    this.session.selectedId.set(id);
    const node = this.session.selected()?.node;
    if (node !== undefined) this.say(this.t('designEdit.announceSelected', { node: this.nameOf(node) }));
  }

  protected onDragStart(event: DragEvent, row: LayerRow): void {
    if (!this.canEdit() || row.position === null) {
      event.preventDefault();
      return;
    }
    event.dataTransfer?.setData('text/plain', row.node.id);
    this.dragId.set(row.node.id);
  }

  protected onDragOver(event: DragEvent, row: LayerRow): void {
    const dragged = this.session.layers().find((item) => item.node.id === this.dragId());
    if (dragged === undefined || dragged.parentId !== row.parentId || row.position === null) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    const after = event.offsetY > target.offsetHeight / 2;
    this.dropTarget.set({ id: row.node.id, after });
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    const dragged = this.session.layers().find((item) => item.node.id === this.dragId());
    const drop = this.dropTarget();
    const target = this.session.layers().find((item) => item.node.id === drop?.id);
    this.endDrag();
    if (dragged?.position == null || target?.position == null || drop === null) return;
    let index = target.position - 1 + (drop.after ? 1 : 0);
    if (dragged.position - 1 < index) index -= 1;
    if (index !== dragged.position - 1) this.apply({ op: 'move', id: dragged.node.id, index });
  }

  protected endDrag(): void {
    this.dragId.set(null);
    this.dropTarget.set(null);
  }

  /** The drop line between siblings, from the renderer's box of the target (addendum §3.2). */
  protected readonly dropLine = computed(() => {
    const drop = this.dropTarget();
    const box = drop === null ? undefined : this.boxOf().get(drop.id);
    if (drop === null || box === undefined) return null;
    return { x: box.x, y: drop.after ? box.y + box.h : box.y, w: box.w };
  });

  /** Layers keys (addendum §7): ↑/↓ move the selection, Esc the parent, ⌥↑/⌥↓ reorder, Delete deletes. */
  protected onLayerKey(event: KeyboardEvent, row: LayerRow): void {
    const rows = this.session.layers();
    const at = rows.indexOf(row);
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.move(row.node.id, event.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    const step: Record<string, number> = { ArrowUp: -1, ArrowDown: 1 };
    const delta = step[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, at + delta))];
      if (next !== undefined) this.focusRow(next.node.id);
    } else if (event.key === 'Escape' && row.parentId !== null) {
      event.preventDefault();
      event.stopPropagation();
      this.focusRow(row.parentId);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && row.parentId !== null) {
      event.preventDefault();
      this.remove(row.node);
    }
  }

  private focusRow(id: string): void {
    this.select(id);
    queueMicrotask(() =>
      (document.querySelector(`[data-layer-id="${CSS.escape(id)}"]`) as HTMLElement | null)?.focus(),
    );
  }

  protected onKey(event: KeyboardEvent): void {
    const isMeta = event.metaKey || event.ctrlKey;
    if (isMeta && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
    } else if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      void this.close();
    }
  }

  // ───────────── revision ─────────────

  /** «Сохранить как правку»: the changes in words first, an optional note, then one revision to the designer. */
  protected async save(): Promise<void> {
    const doc = this.session.doc();
    if (doc === null || this.session.changeCount() === 0 || this.isWaiting()) return;
    await this.sheet.confirm({
      title: this.t('designEdit.dialogTitle'),
      message: this.t('designEdit.dialogMessage'),
      items: [
        ...this.session.facts().map((fact) => factWords(fact, this.t)),
        ...this.session.comments().map((comment) => commentWords(comment, doc, this.t)),
      ],
      input: { label: this.t('designEdit.note'), maxLength: DESIGN_REVISION_NOTE_MAX },
      confirmLabel: this.t('designEdit.send'),
      busyLabel: this.t('designEdit.sending'),
      action: async (note) => {
        const result = await this.revisions.send(this.slug(), this.issue(), this.session.input(note));
        if (!result.ok) {
          if (result.failure.kind === 'moved') await this.board.refreshDoc(this.slug(), this.issue());
          throw new ConfirmFailure(this.failureWords(result.failure));
        }
        this.session.clear();
        this.say(this.t('designEdit.announceSent'));
      },
    });
  }

  protected async withdraw(): Promise<void> {
    const revision = this.latest();
    if (revision === null) return;
    const result = await this.revisions.withdraw(this.slug(), this.issue(), revision.id);
    if (!result.ok) this.say(this.failureWords(result.failure));
  }

  /** L5: leaving with unsaved changes asks first. */
  protected async close(): Promise<void> {
    const count = this.session.changeCount();
    if (count > 0) {
      const leave = await this.sheet.confirm({
        title: this.t('designEdit.leaveTitle'),
        message: this.t('designEdit.leaveMessage', { n: count }),
        confirmLabel: this.t('designEdit.leave'),
        cancelLabel: this.t('designEdit.stay'),
        tone: 'danger',
      });
      if (!leave) return;
    }
    this.closed.emit();
  }

  protected readonly notAppliedWords = computed(() => {
    this.lang();
    return this.session.notApplied().map((fact) => factWords(fact, this.t));
  });

  protected readonly commentMax = DESIGN_REVISION_COMMENT_MAX;

  private failureWords(failure: DesignRevisionFailure): string {
    const key: Record<DesignRevisionFailure['kind'], string> = {
      moved: 'failMoved',
      open: 'failOpen',
      closed: 'failClosed',
      secret: 'failSecret',
      invalid: 'failInvalid',
      offline: 'failOffline',
      'rate-limited': 'failUnavailable',
      'not-installed': 'failUnavailable',
      unavailable: 'failUnavailable',
    };
    return this.t(`designEdit.${key[failure.kind]}`);
  }

  private lastFactWords(): string {
    const fact = this.session.facts().at(-1);
    return fact === undefined ? '' : factWords(fact, this.t);
  }

  private say(text: string): void {
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }
}
