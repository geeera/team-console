// #780 «Живые блоки»: owner edits as operations on node ids (UX spec addendum §3.2). Pure: an op applied to a frame
// gives a new frame, so undo is a stack of frames and a revision is the op list with its words.

import { specOf, type DesignFrame, type DesignNode, type PropValue, type StackLayout } from './design-doc';

export type DesignOp =
  | { readonly kind: 'setText'; readonly id: string; readonly before: string; readonly after: string }
  | {
      readonly kind: 'setProp';
      readonly id: string;
      readonly key: string;
      readonly before: PropValue;
      readonly after: PropValue;
    }
  | {
      readonly kind: 'setLayout';
      readonly id: string;
      readonly key: keyof StackLayout;
      readonly before: string | boolean;
      readonly after: string | boolean;
    }
  | { readonly kind: 'move'; readonly id: string; readonly from: number; readonly to: number }
  | { readonly kind: 'hide'; readonly id: string; readonly hidden: boolean }
  | { readonly kind: 'delete'; readonly id: string };

export interface NodePath {
  readonly node: DesignNode;
  readonly parent: DesignNode | null;
  readonly index: number;
  readonly depth: number;
}

export function childrenOf(node: DesignNode): readonly DesignNode[] {
  return node.type === 'text' ? [] : (node.children ?? []);
}

/** Depth-first in layer order, the root first: the layers panel, Tab order and hit priority. */
export function flatten(frame: DesignFrame): NodePath[] {
  const out: NodePath[] = [];
  const walk = (node: DesignNode, parent: DesignNode | null, index: number, depth: number): void => {
    out.push({ node, parent, index, depth });
    childrenOf(node).forEach((child, i) => walk(child, node, i, depth + 1));
  };
  walk(frame.root, null, 0, 0);
  return out;
}

export function findPath(frame: DesignFrame, id: string): NodePath | null {
  return flatten(frame).find((item) => item.node.id === id) ?? null;
}

function mapNode(
  node: DesignNode,
  id: string,
  change: (node: DesignNode) => DesignNode | null,
): DesignNode | null {
  if (node.id === id) {
    return change(node);
  }
  if (node.type === 'text') {
    return node;
  }
  const children = node.children;
  if (children === undefined) {
    return node;
  }
  let changed = false;
  const next: DesignNode[] = [];
  for (const child of children) {
    const mapped = mapNode(child, id, change);
    if (mapped !== child) {
      changed = true;
    }
    if (mapped !== null) {
      next.push(mapped);
    }
  }
  return changed ? ({ ...node, children: next } as DesignNode) : node;
}

function withRoot(frame: DesignFrame, root: DesignNode | null): DesignFrame {
  return root === null || root.type !== 'stack' ? frame : { ...frame, root };
}

export function applyOp(frame: DesignFrame, op: DesignOp): DesignFrame {
  switch (op.kind) {
    case 'setText':
      return withRoot(
        frame,
        mapNode(frame.root, op.id, (n) => (n.type === 'text' ? { ...n, text: op.after, draft: true } : n)),
      );
    case 'setProp':
      return withRoot(
        frame,
        mapNode(frame.root, op.id, (n) =>
          n.type === 'component' ? { ...n, props: { ...n.props, [op.key]: op.after } } : n,
        ),
      );
    case 'setLayout':
      return withRoot(
        frame,
        mapNode(frame.root, op.id, (n) =>
          n.type === 'stack' ? { ...n, layout: { ...n.layout, [op.key]: op.after } } : n,
        ),
      );
    case 'hide':
      return withRoot(
        frame,
        mapNode(frame.root, op.id, (n) => ({ ...n, hidden: op.hidden })),
      );
    case 'delete':
      return withRoot(
        frame,
        mapNode(frame.root, op.id, () => null),
      );
    case 'move': {
      const path = findPath(frame, op.id);
      if (path?.parent === null || path === null) {
        return frame;
      }
      return withRoot(
        frame,
        mapNode(frame.root, path.parent.id, (parent) => {
          const list = [...childrenOf(parent)];
          const [moved] = list.splice(op.from, 1);
          if (moved === undefined) {
            return parent;
          }
          list.splice(op.to, 0, moved);
          return { ...parent, children: list } as DesignNode;
        }),
      );
    }
  }
}

/** The block's name as the owner reads it: the layer name, else the component and its main text. */
export function nodeLabel(node: DesignNode): string {
  if (node.type === 'text') {
    return `«${node.text.length > 28 ? `${node.text.slice(0, 27)}…` : node.text}»`;
  }
  if (node.type === 'stack') {
    return node.name ?? 'Стек';
  }
  const main = node.props['label'] ?? node.props['name'] ?? node.props['title'];
  const label = specOf(node.component).label;
  return typeof main === 'string' && main !== '' ? `${label} «${main}»` : (node.name ?? label);
}

export function nodeKind(node: DesignNode): string {
  if (node.type === 'text') return 'Текст';
  if (node.type === 'stack') return node.layout.dir === 'row' ? 'Стек ↔' : 'Стек ↕';
  return specOf(node.component).label;
}

const LAYOUT_WORDS: Readonly<Record<string, string>> = {
  gap: 'зазор',
  pad: 'отступ',
  dir: 'направление',
  align: 'выравнивание',
  justify: 'распределение',
  wrap: 'перенос',
  grow: 'растягивать',
  surface: 'фон',
};

/** One revision line in words (UX spec §4 step 3): what the agent reads first. */
export function describeOp(op: DesignOp, frame: DesignFrame): string {
  const target = findPath(frame, op.id)?.node;
  const who = target === undefined ? `блок ${op.id}` : nodeLabel(target);
  switch (op.kind) {
    case 'setText':
      return `Текст: «${op.before}» → «${op.after}»`;
    case 'setProp':
      return `${who}: ${op.key} ${String(op.before) || '—'} → ${String(op.after) || '—'}`;
    case 'setLayout':
      return `${who}: ${LAYOUT_WORDS[op.key] ?? op.key} ${String(op.before)} → ${String(op.after)}`;
    case 'move':
      return `${who}: порядок ${op.from + 1} → ${op.to + 1}`;
    case 'hide':
      return `${who}: ${op.hidden ? 'скрыт' : 'показан'}`;
    case 'delete':
      return `${who}: удалён`;
  }
}
