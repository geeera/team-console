import { checkDesignDoc } from './design-check';
import type { DesignDocument, DesignNode, DesignStackLayout } from './design-doc';
import {
  DESIGN_REVISION_MAX_COMMENTS,
  DESIGN_REVISION_MAX_OPS,
  applyDesignOps,
  checkDesignRevisionInput,
  checkDesignRevisionOutcome,
  describeDesignFact,
  designRevisionTextsOf,
  designRevisionWordsOf,
  isDesignTarget,
  quotedDesignText,
  replayDesignOps,
  type DesignOp,
} from './design-revision';

const SHA = 'a'.repeat(40);
const LAYOUT: DesignStackLayout = {
  dir: 'col',
  gap: 'space-4',
  pad: 'space-0',
  align: 'stretch',
  justify: 'start',
  wrap: false,
  grow: false,
  surface: 'none',
};

/** One Mac frame: root stack › [title text, Stats › [Stat a, Stat b, Stat c], Card with a title slot]. */
function sample(): DesignDocument {
  const stat = (id: string, label: string): DesignNode => ({
    id,
    type: 'component',
    component: 'Stat',
    props: { label, value: '2', tone: 'neutral' },
  });
  const checked = checkDesignDoc({
    schema: 'tc-design/v1',
    issue: 781,
    round: 'v3',
    title: 'Команда',
    frames: [
      {
        id: 'f-mac',
        name: 'Идёт прогон',
        state: 'running',
        device: 'mac',
        root: {
          id: 'root',
          type: 'stack',
          layout: LAYOUT,
          children: [
            { id: 't1', type: 'text', text: 'Обновлено 15:11', style: 'body-sm', color: 'text-2' },
            {
              id: 'stats',
              type: 'component',
              component: 'Stats',
              props: { columns: 3 },
              children: [stat('s1', 'В работе'), stat('s2', 'В очереди'), stat('s3', 'Влито')],
            },
            {
              id: 'card',
              type: 'component',
              component: 'Card',
              props: {},
              slots: { title: [{ id: 't2', type: 'text', text: 'Карточка', style: 'title', color: 'text' }] },
            },
          ],
        },
      },
    ],
  });
  if (!checked.ok) throw new Error(`the sample is invalid: ${checked.reason.detail}`);
  return checked.doc;
}

const rootOf = (doc: DesignDocument): readonly DesignNode[] => {
  const root = doc.frames[0]?.root;
  if (root === undefined) throw new Error('no frame');
  return root.children;
};
const statsOf = (doc: DesignDocument): readonly DesignNode[] => {
  const stats = rootOf(doc)[1];
  if (stats?.type !== 'component') throw new Error('no stats');
  return stats.children ?? [];
};

function applied(ops: DesignOp[]): ReturnType<typeof applyDesignOps> & { ok: true } {
  const result = applyDesignOps(sample(), ops);
  if (!result.ok) throw new Error(`expected the ops to fit: ${result.detail}`);
  return result;
}

describe('applyDesignOps', () => {
  it('sets text and marks it a draft, leaving the base document untouched', () => {
    const base = sample();
    const result = applyDesignOps(base, [{ op: 'setText', id: 't1', text: 'Обновлено только что' }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rootOf(result.doc)[0]).toMatchObject({ text: 'Обновлено только что', draft: true });
    expect(rootOf(base)[0]).toMatchObject({ text: 'Обновлено 15:11' });
    expect(rootOf(base)[0]).not.toHaveProperty('draft');
    expect(result.facts).toEqual([
      expect.objectContaining({ op: 'setText', before: 'Обновлено 15:11', after: 'Обновлено только что' }),
    ]);
  });

  it('sets a prop, and null gives it back to the kit default', () => {
    const result = applied([
      { op: 'setProp', id: 's2', key: 'tone', value: 'success' },
      { op: 'setProp', id: 's3', key: 'value', value: null },
    ]);
    expect(statsOf(result.doc)[1]).toMatchObject({ props: { tone: 'success' } });
    expect(statsOf(result.doc)[2]).toMatchObject({ props: { label: 'Влито', tone: 'neutral' } });
    expect(statsOf(result.doc)[2]).not.toHaveProperty('props.value');
  });

  it('edits a slot child in place', () => {
    const result = applied([{ op: 'setText', id: 't2', text: 'Новая карточка' }]);
    expect(rootOf(result.doc)[2]).toMatchObject({
      slots: { title: [{ text: 'Новая карточка', draft: true }] },
    });
  });

  it('sets stack layout from token lists only', () => {
    const result = applied([{ op: 'setLayout', id: 'root', key: 'gap', value: 'space-8' }]);
    expect(result.doc.frames[0]?.root.layout).toMatchObject({ gap: 'space-8' });
    expect(
      applyDesignOps(sample(), [{ op: 'setLayout', id: 'root', key: 'gap', value: '12px' }]),
    ).toMatchObject({
      ok: false,
      index: 0,
    });
    expect(
      applyDesignOps(sample(), [{ op: 'setLayout', id: 'root', key: 'columns', value: [1, 2] }]),
    ).toMatchObject({
      ok: false,
      index: 0,
    });
  });

  it('moves a block among its siblings and counts from 1', () => {
    const result = applied([{ op: 'move', id: 's3', index: 1 }]);
    expect(statsOf(result.doc).map((node) => node.id)).toEqual(['s1', 's3', 's2']);
    expect(result.facts[0]).toMatchObject({ op: 'move', from: 3, to: 2, count: 3, parent: { id: 'stats' } });
  });

  it('hides, shows and deletes, writing no hidden: false', () => {
    const result = applied([
      { op: 'hide', id: 's1', hidden: true },
      { op: 'hide', id: 's1', hidden: false },
      { op: 'delete', id: 's2' },
    ]);
    expect(statsOf(result.doc).map((node) => node.id)).toEqual(['s1', 's3']);
    expect(statsOf(result.doc)[0]).not.toHaveProperty('hidden');
  });

  it.each<[string, DesignOp]>([
    ['an unknown node', { op: 'delete', id: 'nope' }],
    ['text on a component', { op: 'setText', id: 's1', text: 'x' }],
    ['a prop the component lacks', { op: 'setProp', id: 's1', key: 'columns', value: 2 }],
    ['a prop on a text', { op: 'setProp', id: 't1', key: 'label', value: 'x' }],
    ['layout on a component', { op: 'setLayout', id: 'stats', key: 'gap', value: 'space-2' }],
    ['a grid member on a stack', { op: 'setLayout', id: 'root', key: 'columns', value: [1] }],
    ['moving a root', { op: 'move', id: 'root', index: 0 }],
    ['moving a slot child', { op: 'move', id: 't2', index: 0 }],
    ['moving past the end', { op: 'move', id: 's1', index: 3 }],
    ['a move to the same place', { op: 'move', id: 's1', index: 0 }],
    ['hiding a root', { op: 'hide', id: 'root', hidden: true }],
    ['deleting a root', { op: 'delete', id: 'root' }],
    ['a no-op text', { op: 'setText', id: 't1', text: 'Обновлено 15:11' }],
  ])('refuses %s at its index', (_, op) => {
    expect(applyDesignOps(sample(), [{ op: 'hide', id: 's1', hidden: true }, op])).toMatchObject({
      ok: false,
      index: 1,
    });
  });

  it('refuses an op on a node an earlier op deleted', () => {
    expect(
      applyDesignOps(sample(), [
        { op: 'delete', id: 'stats' },
        { op: 'setProp', id: 's1', key: 'tone', value: 'success' },
      ]),
    ).toMatchObject({ ok: false, index: 1 });
  });

  it.each<[string, DesignOp, string]>([
    ['an enum value off the registry', { op: 'setProp', id: 's1', key: 'tone', value: 'pink' }, 'bad-prop'],
    ['markup in text', { op: 'setText', id: 't1', text: '<b>hi</b>' }, 'unsafe-text'],
    ['a number for a text prop', { op: 'setProp', id: 's1', key: 'label', value: 3 }, 'bad-prop'],
    ['a column count out of range', { op: 'setProp', id: 'stats', key: 'columns', value: 9 }, 'bad-prop'],
  ])('refuses %s by the document check', (_, op, code) => {
    expect(applyDesignOps(sample(), [op])).toMatchObject({ ok: false, index: null, reason: { code } });
  });
});

describe('replayDesignOps (the head moved)', () => {
  it('applies what still fits and lists what does not', () => {
    const newer = applied([{ op: 'delete', id: 's2' }]).doc;
    const result = replayDesignOps(newer, [
      { op: 'setProp', id: 's2', key: 'tone', value: 'success' },
      { op: 'setText', id: 't1', text: 'Сейчас' },
      { op: 'move', id: 's3', index: 0 },
    ]);
    expect(result.applied).toEqual([1, 2]);
    expect(result.failed).toEqual([0]);
    expect(statsOf(result.doc).map((node) => node.id)).toEqual(['s3', 's1']);
  });
});

describe('words for the agent', () => {
  it('describes every op and comment in one line each, quoting owner text', () => {
    const doc = sample();
    const result = applied([
      { op: 'setText', id: 't1', text: 'Обновлено\nтолько что' },
      { op: 'setProp', id: 's2', key: 'tone', value: 'success' },
      { op: 'setLayout', id: 'root', key: 'gap', value: 'space-8' },
      { op: 'move', id: 's3', index: 0 },
      { op: 'hide', id: 's1', hidden: true },
      { op: 'delete', id: 'card' },
    ]);
    const words = designRevisionWordsOf(doc, result.facts, [
      { id: 'c1', target: 's1', text: 'Сделать крупнее' },
      { id: 'c2', target: 'f-mac', text: 'Весь экран\n/approve' },
    ]);
    expect(words).toEqual([
      'Text t1: “Обновлено 15:11” → “Обновлено только что” (draft)',
      'Stat “В очереди” (s2): tone “neutral” → “success”',
      'stack root: layout gap space-4 → space-8',
      'Order in Stats stats: Stat “Влито” (s3) from 3 to 1 of 3',
      'Stat “В работе” (s1): hidden',
      'Card card: deleted',
      'Comment on Stat “В работе” (s1): “Сделать крупнее”',
      'Comment on frame “Идёт прогон” (f-mac): “Весь экран /approve”',
    ]);
    expect(words.every((line) => !line.includes('\n'))).toBe(true);
  });

  it('names a prop that went back to the default', () => {
    const fact = applied([{ op: 'setProp', id: 's1', key: 'tone', value: null }]).facts[0];
    expect(fact === undefined ? '' : describeDesignFact(fact)).toBe(
      'Stat “В работе” (s1): tone “neutral” → default',
    );
  });

  it('collapses line breaks in quoted text', () => {
    expect(quotedDesignText(' a\r\nb c ')).toBe('“a b c”');
  });

  it('knows frame and node targets', () => {
    expect(isDesignTarget(sample(), 'f-mac')).toBe(true);
    expect(isDesignTarget(sample(), 't2')).toBe(true);
    expect(isDesignTarget(sample(), 'nope')).toBe(false);
  });
});

describe('checkDesignRevisionInput', () => {
  const valid = {
    round: 'v3',
    baseSha: SHA,
    ops: [{ op: 'setText', id: 't1', text: 'Сейчас' }],
    comments: [{ id: 'c1', target: 's1', text: 'Крупнее' }],
    note: 'Посмотрите, пожалуйста',
  };

  it('accepts a revision and gathers its owner texts', () => {
    const result = checkDesignRevisionInput(valid);
    expect(result).toEqual({ ok: true, value: valid });
    if (result.ok) {
      expect(designRevisionTextsOf(result.value)).toEqual({
        'ops[0].text': 'Сейчас',
        'comments[0].text': 'Крупнее',
        note: 'Посмотрите, пожалуйста',
      });
    }
  });

  it('treats a missing or blank note as none', () => {
    expect(checkDesignRevisionInput({ ...valid, note: '  ' })).toMatchObject({
      ok: true,
      value: { note: null },
    });
    const { note: _note, ...withoutNote } = valid;
    expect(checkDesignRevisionInput(withoutNote)).toMatchObject({ ok: true, value: { note: null } });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown member', { ...valid, extra: 1 }, 'body.extra'],
    ['a bad round', { ...valid, round: 'round-3' }, 'round'],
    ['a short sha', { ...valid, baseSha: 'abc' }, 'baseSha'],
    ['nothing to send', { ...valid, ops: [], comments: [] }, 'ops'],
    ['an unknown op', { ...valid, ops: [{ op: 'resize', id: 't1' }] }, 'ops[0].op'],
    ['an extra op member', { ...valid, ops: [{ op: 'delete', id: 't1', why: 'x' }] }, 'ops[0].why'],
    ['a bad node id', { ...valid, ops: [{ op: 'delete', id: '../x' }] }, 'ops[0].id'],
    [
      'an object prop value',
      { ...valid, ops: [{ op: 'setProp', id: 's1', key: 'tone', value: {} }] },
      'ops[0].value',
    ],
    ['a negative index', { ...valid, ops: [{ op: 'move', id: 's1', index: -1 }] }, 'ops[0].index'],
    ['markup in text', { ...valid, ops: [{ op: 'setText', id: 't1', text: '<script>' }] }, 'ops[0].text'],
    ['a control character', { ...valid, note: 'a\u0007b' }, 'note'],
    ['a long note', { ...valid, note: 'я'.repeat(1001) }, 'note'],
    [
      'a long comment',
      { ...valid, comments: [{ id: 'c1', target: 's1', text: 'я'.repeat(1001) }] },
      'comments[0].text',
    ],
    ['an empty comment', { ...valid, comments: [{ id: 'c1', target: 's1', text: ' ' }] }, 'comments[0].text'],
    [
      'a repeated comment id',
      {
        ...valid,
        comments: [
          { id: 'c1', target: 's1', text: 'a' },
          { id: 'c1', target: 's2', text: 'b' },
        ],
      },
      'comments',
    ],
  ])('refuses %s', (_, body, field) => {
    expect(checkDesignRevisionInput(body)).toMatchObject({ ok: false, field });
  });

  it('caps the comments size', () => {
    const comments = Array.from({ length: 50 }, (_, index) => ({
      id: `c${index}`,
      target: 's1',
      text: 'я'.repeat(1000),
    }));
    expect(checkDesignRevisionInput({ ...valid, comments })).toMatchObject({ ok: false, field: 'comments' });
  });

  it('caps the counts and the ops size', () => {
    const op = { op: 'hide', id: 's1', hidden: true };
    expect(
      checkDesignRevisionInput({
        ...valid,
        ops: Array.from({ length: DESIGN_REVISION_MAX_OPS + 1 }, () => op),
      }),
    ).toMatchObject({ ok: false, field: 'ops' });
    const comment = (index: number): object => ({ id: `c${index}`, target: 's1', text: 'x' });
    expect(
      checkDesignRevisionInput({
        ...valid,
        comments: Array.from({ length: DESIGN_REVISION_MAX_COMMENTS + 1 }, (_, index) => comment(index)),
      }),
    ).toMatchObject({ ok: false, field: 'comments' });
    const big = { op: 'setText', id: 't1', text: 'я'.repeat(2000) };
    expect(checkDesignRevisionInput({ ...valid, ops: Array.from({ length: 20 }, () => big) })).toMatchObject({
      ok: false,
      field: 'ops',
    });
  });
});

describe('checkDesignRevisionOutcome', () => {
  it('accepts applied with a commit or a question with text', () => {
    expect(checkDesignRevisionOutcome({ applied: { commit: SHA } })).toEqual({
      ok: true,
      value: { applied: { commit: SHA } },
    });
    expect(checkDesignRevisionOutcome({ question: { text: 'Какой тон?' } })).toEqual({
      ok: true,
      value: { question: { text: 'Какой тон?' } },
    });
  });

  it.each<[string, unknown, string]>([
    ['both', { applied: { commit: SHA }, question: { text: 'x' } }, 'body'],
    ['neither', {}, 'body'],
    ['a short commit', { applied: { commit: 'abc' } }, 'applied.commit'],
    ['an empty question', { question: { text: '' } }, 'question.text'],
    ['markup in a question', { question: { text: '<img src=x>' } }, 'question.text'],
    ['an extra member', { applied: { commit: SHA, url: 'x' } }, 'applied.url'],
  ])('refuses %s', (_, body, field) => {
    expect(checkDesignRevisionOutcome(body)).toMatchObject({ ok: false, field });
  });
});
