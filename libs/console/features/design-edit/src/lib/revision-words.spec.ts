import { applyDesignOps, type DesignOp } from '@shared/contracts';
import { EDIT_SAMPLE_DOC } from './edit-sample';
import { commentWords, factWords, type Translate } from './revision-words';

// A stand-in for the catalogue: the key and its parameters, so each line shows what it was given.
const t: Translate = (key, params) =>
  params === undefined
    ? key
    : `${key}(${Object.entries(params)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')})`;

function words(op: DesignOp): string {
  const result = applyDesignOps(EDIT_SAMPLE_DOC, [op]);
  if (!result.ok || result.facts[0] === undefined)
    throw new Error(`the op does not fit: ${JSON.stringify(op)}`);
  return factWords(result.facts[0], t);
}

describe('factWords', () => {
  it('words every op kind with the block named by its kind and main text', () => {
    expect(words({ op: 'setText', id: 't1', text: 'Сейчас' })).toBe(
      'designEdit.op.setText(before=«Обновлено 15:11», after=«Сейчас»)',
    );
    expect(words({ op: 'setProp', id: 's2', key: 'tone', value: 'success' })).toBe(
      'designEdit.op.set(node=Stat «В очереди», key=tone, before=«neutral», after=«success»)',
    );
    expect(words({ op: 'setProp', id: 's2', key: 'tone', value: null })).toContain(
      'after=designEdit.default',
    );
    expect(words({ op: 'setLayout', id: 'root', key: 'gap', value: 'space-4' })).toBe(
      'designEdit.op.set(node=designEdit.kind.stack «Страница», key=designEdit.layout.gap, before=space-6, after=space-4)',
    );
    expect(words({ op: 'move', id: 's3', index: 0 })).toBe(
      'designEdit.op.move(node=Stat «Влито», from=3, to=1, count=3)',
    );
    expect(words({ op: 'hide', id: 's1', hidden: true })).toBe('designEdit.op.hide(node=Stat «В работе»)');
    expect(words({ op: 'delete', id: 'card' })).toBe('designEdit.op.delete(node=Card)');
  });

  it('quotes owner text on one line and cuts it at 40 characters', () => {
    const line = words({ op: 'setText', id: 't1', text: `${'я'.repeat(30)}\n${'ю'.repeat(30)}` });
    expect(line).toContain(`after=«${'я'.repeat(30)} ${'ю'.repeat(8)}…»`);
    expect(line).not.toContain('\n');
  });
});

describe('commentWords', () => {
  it('names a frame, a block, or the bare id of one the document no longer has', () => {
    expect(commentWords({ id: 'c1', target: 'f-mac', text: 'Весь экран' }, EDIT_SAMPLE_DOC, t)).toBe(
      'designEdit.op.comment(node=designEdit.kind.frame «Идёт прогон», text=«Весь экран»)',
    );
    expect(commentWords({ id: 'c2', target: 's1', text: 'Крупнее' }, EDIT_SAMPLE_DOC, t)).toContain(
      'node=Stat «В работе»',
    );
    expect(commentWords({ id: 'c3', target: 'gone', text: 'x' }, EDIT_SAMPLE_DOC, t)).toContain('node=gone');
  });
});
