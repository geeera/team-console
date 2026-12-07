import { computed, Injectable, signal } from '@angular/core';
import {
  applyDesignOps,
  checkDesignDoc,
  designChildrenOf,
  replayDesignOps,
  type DesignDocument,
  type DesignFrame,
  type DesignNode,
  type DesignOp,
  type DesignOpFact,
  type DesignRevisionComment,
  type DesignRevisionInput,
} from '@shared/contracts';

/** One row of the layers tree, in layer order: the node, its depth (root 1) and its place among its siblings. */
export interface LayerRow {
  readonly node: DesignNode;
  readonly level: number;
  readonly parentId: string | null;
  /** 1-based among the siblings it can be reordered with; `null` for a root or a slot child. */
  readonly position: number | null;
  readonly siblings: number;
}

function layersOf(frame: DesignFrame): LayerRow[] {
  const rows: LayerRow[] = [];
  const walk = (node: DesignNode, level: number, parent: DesignNode | null): void => {
    const own = parent === null ? null : ownChildren(parent);
    const index = own?.indexOf(node) ?? -1;
    rows.push({
      node,
      level,
      parentId: parent?.id ?? null,
      position: index === -1 ? null : index + 1,
      siblings: own?.length ?? 0,
    });
    for (const child of designChildrenOf(node)) walk(child, level + 1, node);
  };
  walk(frame.root, 1, null);
  return rows;
}

function ownChildren(node: DesignNode): readonly DesignNode[] | null {
  if (node.type === 'stack' || node.type === 'grid') return node.children;
  if (node.type === 'component') return node.children ?? null;
  return null;
}

/**
 * One frame's Правка (#1171, addendum §3): the round's document, the owner's ops on top of it and the comments. Pure
 * state, provided per editor: the document shown is always `applyDesignOps(base, ops)`, so undo is dropping the last
 * op and nothing is ever edited in place. An op that does not fit is refused here, before it is ever sent.
 */
@Injectable()
export class DesignEditSession {
  private readonly base = signal<DesignDocument | null>(null);
  private readonly done = signal<readonly DesignOp[]>([]);
  private readonly undone = signal<readonly DesignOp[]>([]);
  private nextComment = 1;

  readonly frameId = signal<string | null>(null);
  readonly round = signal('');
  readonly baseSha = signal('');
  readonly comments = signal<readonly DesignRevisionComment[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly hoverId = signal<string | null>(null);
  /** Changes that no longer fit the newer head (addendum §6 L8), as they read on the old one: shown, offered again. */
  readonly notApplied = signal<readonly DesignOpFact[]>([]);

  private readonly result = computed(() => {
    const base = this.base();
    return base === null ? null : applyDesignOps(base, this.done());
  });
  readonly doc = computed(() => {
    const result = this.result();
    return result?.ok === true ? result.doc : this.base();
  });
  readonly facts = computed<readonly DesignOpFact[]>(() => {
    const result = this.result();
    return result?.ok === true ? result.facts : [];
  });
  readonly ops = this.done.asReadonly();
  readonly frame = computed(() => this.doc()?.frames.find((frame) => frame.id === this.frameId()) ?? null);
  readonly layers = computed(() => {
    const frame = this.frame();
    return frame === null ? [] : layersOf(frame);
  });
  readonly selected = computed(() => this.layers().find((row) => row.node.id === this.selectedId()) ?? null);
  readonly canUndo = computed(() => this.done().length > 0);
  readonly canRedo = computed(() => this.undone().length > 0);
  readonly changeCount = computed(() => this.done().length + this.comments().length);

  /** Opens a frame of a checked document; a document that fails the check leaves the session empty. */
  open(document: unknown, frameId: string, round: string, sha: string): boolean {
    const checked = checkDesignDoc(document);
    if (!checked.ok || !checked.doc.frames.some((frame) => frame.id === frameId)) {
      this.base.set(null);
      return false;
    }
    this.base.set(checked.doc);
    this.frameId.set(frameId);
    this.round.set(round);
    this.baseSha.set(sha);
    this.clear();
    return true;
  }

  /** The design moved (L8): the edits are replayed on the new head, and what no longer fits is kept aside in words. */
  rebase(document: unknown, round: string, sha: string): void {
    const checked = checkDesignDoc(document);
    if (!checked.ok) return;
    const replay = replayDesignOps(checked.doc, this.done());
    const ops = this.done();
    const before = this.facts();
    this.base.set(checked.doc);
    this.round.set(round);
    this.baseSha.set(sha);
    this.done.set(replay.applied.flatMap((index) => ops[index] ?? []));
    this.undone.set([]);
    this.notApplied.set(replay.failed.flatMap((index) => before[index] ?? []));
    this.comments.update((list) => list.filter((comment) => this.hasTarget(checked.doc, comment.target)));
    // A block the new head no longer has cannot stay selected or hovered.
    for (const id of [this.selectedId, this.hoverId]) {
      const current = id();
      if (current !== null && !this.hasTarget(checked.doc, current)) id.set(null);
    }
  }

  /** Applies one op when it fits the document as edited so far; `false` (nothing changes) when it does not. */
  apply(op: DesignOp): boolean {
    const doc = this.doc();
    if (doc === null || !applyDesignOps(doc, [op]).ok) return false;
    this.done.update((list) => [...list, op]);
    this.undone.set([]);
    return true;
  }

  undo(): DesignOp | null {
    const last = this.done().at(-1);
    if (last === undefined) return null;
    this.done.update((list) => list.slice(0, -1));
    this.undone.update((list) => [last, ...list]);
    return last;
  }

  redo(): DesignOp | null {
    const next = this.undone()[0];
    if (next === undefined) return null;
    this.undone.update((list) => list.slice(1));
    this.done.update((list) => [...list, next]);
    return next;
  }

  /** Moves the node one place within its stack (⌥↑ / ⌥↓). */
  moveBy(id: string, delta: -1 | 1): boolean {
    const row = this.layers().find((item) => item.node.id === id);
    if (row?.position == null) return false;
    const index = row.position - 1 + delta;
    return index >= 0 && index < row.siblings && this.apply({ op: 'move', id, index });
  }

  addComment(target: string, text: string): boolean {
    const value = text.trim();
    if (value === '') return false;
    this.comments.update((list) => [...list, { id: `c${String(this.nextComment++)}`, target, text: value }]);
    return true;
  }

  removeComment(id: string): void {
    this.comments.update((list) => list.filter((comment) => comment.id !== id));
  }

  /** What «Сохранить как правку» sends. */
  input(note: string): DesignRevisionInput {
    return {
      round: this.round(),
      baseSha: this.baseSha(),
      ops: this.done(),
      comments: this.comments(),
      note: note.trim() === '' ? null : note.trim(),
    };
  }

  /** After a send: the edits are the revision's now. */
  clear(): void {
    this.done.set([]);
    this.undone.set([]);
    this.comments.set([]);
    this.notApplied.set([]);
    this.nextComment = 1;
  }

  private hasTarget(doc: DesignDocument, target: string): boolean {
    return doc.frames.some(
      (frame) => frame.id === target || layersOf(frame).some((row) => row.node.id === target),
    );
  }
}
