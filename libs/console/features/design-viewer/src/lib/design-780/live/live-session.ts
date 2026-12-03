import { computed, Injectable, signal } from '@angular/core';
import type { Lang } from '../canvas.model';
import type { DesignFrame, PropValue, StackLayout } from './design-doc';
import { liveText, type LiveCopyKey } from './live.copy';
import { applyOp, describeOp, findPath, flatten, type DesignOp } from './design-ops';

// #780 «Живые блоки»: one frame's edit session. Provided per rendered frame, so a board of read-only frames and the
// editor share the renderer and only the editor's session accepts ops. Local only: nothing is sent anywhere, and
// «Сохранить как правку» in the prototype plays the agent's answer back after a pause.

export interface DesignComment {
  readonly id: number;
  readonly nodeId: string;
  readonly text: string;
}

export interface AppliedOp {
  readonly op: DesignOp;
  readonly words: string;
}

export type RevisionState =
  | { readonly kind: 'none' }
  | { readonly kind: 'composing' }
  | { readonly kind: 'sent'; readonly count: number }
  | { readonly kind: 'applied'; readonly commit: string; readonly count: number };

@Injectable()
export class LiveSession {
  readonly editable = signal(false);
  /** Blocks can be selected (the editor, phone included); board frames are pictures only. */
  readonly selectable = signal(false);
  readonly lang = signal<Lang>('ru');
  private readonly base = signal<DesignFrame | null>(null);
  private readonly past = signal<readonly { frame: DesignFrame; applied: AppliedOp }[]>([]);
  private readonly future = signal<readonly { frame: DesignFrame; applied: AppliedOp }[]>([]);
  private readonly current = signal<DesignFrame | null>(null);

  readonly frame = computed(() => this.current());
  readonly selectedId = signal<string | null>(null);
  readonly hoverId = signal<string | null>(null);
  readonly editingTextId = signal<string | null>(null);
  readonly dragId = signal<string | null>(null);
  readonly dropTarget = signal<{ id: string; after: boolean } | null>(null);
  readonly comments = signal<readonly DesignComment[]>([]);
  readonly revision = signal<RevisionState>({ kind: 'none' });
  readonly announcement = signal('');

  readonly ops = computed(() => this.past().map((step) => step.applied));
  readonly canUndo = computed(() => this.past().length > 0);
  readonly canRedo = computed(() => this.future().length > 0);
  readonly changeCount = computed(() => this.past().length + this.comments().length);
  readonly flat = computed(() => {
    const frame = this.current();
    return frame === null ? [] : flatten(frame);
  });
  readonly selected = computed(() => {
    const id = this.selectedId();
    const frame = this.current();
    return id === null || frame === null ? null : findPath(frame, id);
  });

  load(frame: DesignFrame, editable: boolean): void {
    if (this.base() === frame) {
      this.editable.set(editable);
      return;
    }
    this.base.set(frame);
    this.current.set(frame);
    this.past.set([]);
    this.future.set([]);
    this.editable.set(editable);
  }

  t(key: LiveCopyKey, values: Readonly<Record<string, string | number>> = {}): string {
    return liveText(this.lang(), key, values);
  }

  commentsFor(nodeId: string): number {
    return this.comments().filter((comment) => comment.nodeId === nodeId).length;
  }

  apply(op: DesignOp): void {
    const frame = this.current();
    if (frame === null || !this.editable() || this.revision().kind === 'sent') {
      return;
    }
    const applied = { op, words: describeOp(op, frame) };
    this.past.update((list) => [...list, { frame, applied }]);
    this.future.set([]);
    this.current.set(applyOp(frame, op));
    this.say(applied.words);
  }

  undo(): void {
    const last = this.past().at(-1);
    const frame = this.current();
    if (last === undefined || frame === null) {
      return;
    }
    this.past.update((list) => list.slice(0, -1));
    this.future.update((list) => [{ frame, applied: last.applied }, ...list]);
    this.current.set(last.frame);
    this.say(`Отменено: ${last.applied.words}`);
  }

  redo(): void {
    const next = this.future()[0];
    const frame = this.current();
    if (next === undefined || frame === null) {
      return;
    }
    this.future.update((list) => list.slice(1));
    this.past.update((list) => [...list, { frame, applied: next.applied }]);
    this.current.set(next.frame);
    this.say(`Повторено: ${next.applied.words}`);
  }

  setText(id: string, after: string): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path?.node.type === 'text' && path.node.text !== after && after.trim() !== '') {
      this.apply({ kind: 'setText', id, before: path.node.text, after: after.trim() });
    }
  }

  setProp(id: string, key: string, after: PropValue): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path?.node.type === 'component' && path.node.props[key] !== after) {
      this.apply({ kind: 'setProp', id, key, before: path.node.props[key] ?? '', after });
    }
  }

  setLayout(id: string, key: keyof StackLayout, after: string | boolean): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path?.node.type === 'stack' && path.node.layout[key] !== after) {
      this.apply({ kind: 'setLayout', id, key, before: path.node.layout[key], after });
    }
  }

  /** Reorders inside the node's own auto-layout only (moving between stacks is later, spec §3.2). */
  move(id: string, delta: number): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path === null || path.parent === null || path.parent.type === 'text') {
      return;
    }
    const count = path.parent.children?.length ?? 0;
    const to = Math.max(0, Math.min(count - 1, path.index + delta));
    if (to !== path.index) {
      this.apply({ kind: 'move', id, from: path.index, to });
    }
  }

  moveTo(id: string, targetId: string, after: boolean): void {
    const frame = this.current() as DesignFrame;
    const path = findPath(frame, id);
    const target = findPath(frame, targetId);
    if (
      path === null ||
      target === null ||
      path.parent === null ||
      path.parent !== target.parent ||
      id === targetId
    ) {
      return;
    }
    let to = target.index + (after ? 1 : 0);
    if (path.index < to) {
      to -= 1;
    }
    if (to !== path.index) {
      this.apply({ kind: 'move', id, from: path.index, to });
    }
  }

  toggleHidden(id: string): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path !== null && path.parent !== null) {
      this.apply({ kind: 'hide', id, hidden: path.node.hidden !== true });
    }
  }

  remove(id: string): void {
    const path = findPath(this.current() as DesignFrame, id);
    if (path !== null && path.parent !== null) {
      this.apply({ kind: 'delete', id });
      this.selectedId.set(path.parent.id);
    }
  }

  addComment(nodeId: string, text: string): void {
    const value = text.trim();
    if (value === '') {
      return;
    }
    this.comments.update((list) => [...list, { id: list.length + 1, nodeId, text: value }]);
    this.say('Комментарий добавлен');
  }

  /** Esc goes to the parent, Enter into the first child (spec §3.2). */
  selectParent(): void {
    const parent = this.selected()?.parent;
    if (parent !== null && parent !== undefined) {
      this.selectedId.set(parent.id);
    }
  }

  selectFirstChild(): void {
    const node = this.selected()?.node;
    const first = node === undefined || node.type === 'text' ? undefined : node.children?.[0];
    if (first !== undefined) {
      this.selectedId.set(first.id);
    }
  }

  selectStep(delta: number): void {
    const flat = this.flat();
    const at = flat.findIndex((item) => item.node.id === this.selectedId());
    const next = flat[Math.max(0, Math.min(flat.length - 1, at + delta))];
    if (next !== undefined) {
      this.selectedId.set(next.node.id);
    }
  }

  send(): void {
    const count = this.changeCount();
    this.revision.set({ kind: 'sent', count });
    this.say('Правка сохранена, отправлена агенту');
    setTimeout(() => {
      this.revision.set({ kind: 'applied', commit: '7c41e2a', count });
      this.say('Агент применил правку: 7c41e2a');
    }, 4200);
  }

  /** The story shortcut: a revision already answered, for the screenshot of the loop's end. */
  markApplied(): void {
    this.revision.set({ kind: 'applied', commit: '7c41e2a', count: this.changeCount() });
  }

  private say(text: string): void {
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }
}
