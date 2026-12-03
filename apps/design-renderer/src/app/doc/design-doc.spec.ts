import { FIXTURE_DOC } from '../testing/fixture-doc';
import { checkDesignDoc, frameSizeOf, nodeIdsOf, type DesignNode } from './design-doc';

const clone = (): typeof FIXTURE_DOC => structuredClone(FIXTURE_DOC);
const rootOf = (doc: unknown): Record<string, unknown> =>
  ((doc as { frames: { root: Record<string, unknown> }[] }).frames[0] as { root: Record<string, unknown> })
    .root;

describe('checkDesignDoc (provisional until #780 S1)', () => {
  it('accepts the fixture', () => {
    expect(checkDesignDoc(FIXTURE_DOC)).toEqual({ ok: true, doc: FIXTURE_DOC });
  });

  it.each([
    [
      'an unknown component',
      (doc: unknown) =>
        ((rootOf(doc)['children'] as unknown[])[2] = {
          id: 'x',
          type: 'component',
          component: 'Foo',
          props: {},
        }),
      'unknown component "Foo"',
    ],
    [
      'an unknown prop',
      (doc: unknown) =>
        ((rootOf(doc)['children'] as Record<string, unknown>[])[2]!['props'] = { onclick: 'x' }),
      'unknown key "onclick"',
    ],
    [
      'a raw colour',
      (doc: unknown) => ((rootOf(doc)['children'] as Record<string, unknown>[])[0]!['color'] = '#f00'),
      'text.color',
    ],
    [
      'a raw length',
      (doc: unknown) => ((rootOf(doc)['layout'] as Record<string, unknown>)['gap'] = '12px'),
      'layout.gap',
    ],
    ['markup in a key', (doc: unknown) => (rootOf(doc)['innerHTML'] = '<img>'), 'unknown key "innerHTML"'],
    [
      'a duplicate id',
      (doc: unknown) => ((rootOf(doc)['children'] as Record<string, unknown>[])[1]!['id'] = 'n-title'),
      'duplicate id',
    ],
    [
      'an unknown node type',
      (doc: unknown) => ((rootOf(doc)['children'] as unknown[])[0] = { id: 'x', type: 'script' }),
      'unknown node type "script"',
    ],
    [
      'children on a leaf',
      (doc: unknown) => ((rootOf(doc)['children'] as Record<string, unknown>[])[2]!['children'] = []),
      'takes no children',
    ],
  ])('refuses %s with one reason', (_case, spoil, reason) => {
    const doc = clone();
    spoil(doc);
    const checked = checkDesignDoc(doc);

    expect(checked.ok).toBe(false);
    expect(checked.ok === false && checked.reason).toContain(reason);
  });

  it('refuses another schema and a document that is not an object', () => {
    expect(checkDesignDoc({ ...FIXTURE_DOC, schema: 'tc-design/v2' }).ok).toBe(false);
    expect(checkDesignDoc('{}').ok).toBe(false);
    expect(checkDesignDoc(null).ok).toBe(false);
  });

  it('refuses more nodes than the cap', () => {
    const doc = clone();
    rootOf(doc)['children'] = Array.from({ length: 4001 }, (_, i) => ({
      id: `t${i}`,
      type: 'text',
      text: '',
      style: 'body',
    }));

    expect(checkDesignDoc(doc)).toEqual({ ok: false, reason: 'more than 4000 nodes' });
  });

  it('lists every node id of a frame and sizes its device', () => {
    const root = FIXTURE_DOC.frames[0]!.root as unknown as DesignNode;

    expect([...nodeIdsOf(root)]).toContain('n-stat-2');
    expect(frameSizeOf('phone')).toEqual({ w: 375, h: 812 });
    expect(frameSizeOf({ w: 800, h: 600 })).toEqual({ w: 800, h: 600 });
  });
});
