import {
  designNodeRefOf,
  designNodePlacesOf,
  type DesignDocument,
  type DesignNodeRef,
  type DesignOpFact,
  type DesignPropValue,
  type DesignRevisionComment,
} from '@shared/contracts';

/** `TranslocoService.translate`, narrowed to what the words need. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

const QUOTE_MAX = 40;

/** Owner text in the owner's quotes, on one line and cut short: plain text, interpolated by the template only. */
function quoted(text: string): string {
  const line = [...text.replace(/\s+/g, ' ').trim()];
  return `«${line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX - 1).join('')}…` : line.join('')}»`;
}

/** A block as the owner reads it: the layer name, else its kind and main text (addendum §7: «Stat «В работе»»). */
export function nodeWords(ref: DesignNodeRef, t: Translate): string {
  const kind = ref.component ?? t(`designEdit.kind.${ref.type}`);
  if (ref.name !== null) return `${kind} ${quoted(ref.name)}`;
  return ref.text === null ? kind : `${kind} ${quoted(ref.text)}`;
}

function valueWords(value: DesignPropValue | string | null, t: Translate): string {
  if (value === null || value === '—') return t('designEdit.default');
  if (typeof value === 'boolean') return t(value ? 'designEdit.on' : 'designEdit.off');
  return typeof value === 'string' ? quoted(value) : String(value);
}

/** One change in the owner's language, the same facts the agent reads in English. */
export function factWords(fact: DesignOpFact, t: Translate): string {
  const node = nodeWords(fact.node, t);
  switch (fact.op) {
    case 'setText':
      return t('designEdit.op.setText', { before: quoted(fact.before), after: quoted(fact.after) });
    case 'setProp':
      return t('designEdit.op.set', {
        node,
        key: fact.key,
        before: valueWords(fact.before, t),
        after: valueWords(fact.after, t),
      });
    case 'setLayout':
      return t('designEdit.op.set', {
        node,
        key: t(`designEdit.layout.${fact.key}`),
        before: fact.before,
        after: fact.after,
      });
    case 'move':
      return t('designEdit.op.move', { node, from: fact.from, to: fact.to, count: fact.count });
    case 'hide':
      return t(fact.hidden ? 'designEdit.op.hide' : 'designEdit.op.show', { node });
    case 'delete':
      return t('designEdit.op.delete', { node });
  }
}

/** A comment in words, with what it is pinned to: a frame, a block, or an id the newer head no longer has. */
export function commentWords(comment: DesignRevisionComment, doc: DesignDocument, t: Translate): string {
  const frame = doc.frames.find((item) => item.id === comment.target);
  const place = designNodePlacesOf(doc).get(comment.target);
  const target =
    frame !== undefined
      ? `${t('designEdit.kind.frame')} ${quoted(frame.name)}`
      : place === undefined
        ? comment.target
        : nodeWords(designNodeRefOf(place.node), t);
  return t('designEdit.op.comment', { node: target, text: quoted(comment.text) });
}
