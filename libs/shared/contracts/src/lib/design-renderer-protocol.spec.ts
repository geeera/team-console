import {
  DESIGN_BOXES_MAX,
  DESIGN_BOX_COORD_MAX,
  DESIGN_EDIT_TEXT_MAX,
  DESIGN_FAILURE_DETAIL_MAX,
  designNodeIdsOf,
  isDesignId,
  isFromConsole,
  isFromRenderer,
  parseHostMessage,
  parseRendererMessage,
} from './design-renderer-protocol';

const render = {
  kind: 'tc-design:render',
  v: 1,
  seq: 3,
  doc: { schema: 'tc-design/v1' },
  frameId: 'f-phone',
  theme: 'dark',
  motion: 'reduce',
  lang: 'ru',
  mode: 'view',
};
const known = new Set(['n1', 'n2']);
const box = { id: 'n1', x: 0, y: 10.5, w: 375, h: 40 };

describe('parseHostMessage (what the renderer accepts)', () => {
  it('accepts a render with the document left unchecked for the renderer’s own check', () => {
    expect(parseHostMessage(render)).toEqual(render);
  });

  it('accepts a theme switch', () => {
    expect(parseHostMessage({ kind: 'tc-design:theme', v: 1, theme: 'light' })).toEqual({
      kind: 'tc-design:theme',
      v: 1,
      theme: 'light',
    });
  });

  it.each([
    ['an unknown kind', { ...render, kind: 'tc-design:eval' }],
    ['another protocol version', { ...render, v: 2 }],
    ['an extra key', { ...render, script: 'alert(1)' }],
    [
      'a missing key',
      { kind: 'tc-design:render', v: 1, seq: 1, doc: {}, frameId: 'f', theme: 'dark', lang: 'ru' },
    ],
    ['a theme off the list', { ...render, theme: 'night' }],
    ['a motion off the list', { ...render, motion: 'fast' }],
    ['a language off the list', { ...render, lang: 'ja' }],
    ['a mode off the list', { ...render, mode: 'admin' }],
    ['a negative seq', { ...render, seq: -1 }],
    ['a fractional seq', { ...render, seq: 1.5 }],
    ['a frame id with markup', { ...render, frameId: '<img src=x>' }],
    ['an array', [render]],
    ['a string', JSON.stringify(render)],
    ['null', null],
    ['a class instance', Object.assign(new (class Message {})(), render)],
  ])('drops %s', (_case, data) => {
    expect(parseHostMessage(data)).toBeNull();
  });
});

describe('parseRendererMessage (what the console accepts)', () => {
  it('accepts ready', () => {
    expect(parseRendererMessage({ kind: 'tc-design:ready', v: 1 }, known)).toEqual({
      kind: 'tc-design:ready',
      v: 1,
    });
  });

  it('accepts boxes of known nodes and returns fresh objects', () => {
    const sent = { kind: 'tc-design:rendered', v: 1, seq: 3, boxes: [box, { ...box, id: 'n2' }] };
    const parsed = parseRendererMessage(sent, known);

    expect(parsed).toEqual(sent);
    expect(parsed).not.toBe(sent);
    expect(parsed?.kind === 'tc-design:rendered' && parsed.boxes[0]).not.toBe(box);
  });

  it.each([
    ['an unknown id', [{ ...box, id: 'n9' }]],
    ['a duplicate id', [box, box]],
    ['a NaN coordinate', [{ ...box, x: Number.NaN }]],
    ['an infinite width', [{ ...box, w: Number.POSITIVE_INFINITY }]],
    ['a negative height', [{ ...box, h: -1 }]],
    ['a coordinate past the bound', [{ ...box, y: DESIGN_BOX_COORD_MAX + 1 }]],
    ['a string coordinate', [{ ...box, x: '0' }]],
    ['an extra key on a box', [{ ...box, html: '<b>' }]],
    ['a box that is not an object', ['n1']],
  ])('drops a render answer with %s, whole', (_case, boxes) => {
    expect(parseRendererMessage({ kind: 'tc-design:rendered', v: 1, seq: 1, boxes }, known)).toBeNull();
  });

  it('drops more boxes than the node cap', () => {
    const ids = new Set(Array.from({ length: DESIGN_BOXES_MAX + 1 }, (_, i) => `n${i}`));
    const boxes = [...ids].map((id) => ({ ...box, id }));

    expect(parseRendererMessage({ kind: 'tc-design:rendered', v: 1, seq: 1, boxes }, ids)).toBeNull();
  });

  it('accepts a failure with the check’s reason code, and bounded plain text', () => {
    const failed = {
      kind: 'tc-design:failed',
      v: 1,
      seq: 2,
      reason: 'doc-invalid',
      code: 'unknown-component',
      value: 'Foo',
      detail: 'unknown component',
    };

    expect(parseRendererMessage(failed, known)).toEqual(failed);
    expect(
      parseRendererMessage({ ...failed, reason: 'frame-not-found', code: null, value: '' }, known),
    ).toEqual({ ...failed, reason: 'frame-not-found', code: null, value: '' });
    expect(
      parseRendererMessage({ ...failed, detail: 'x'.repeat(DESIGN_FAILURE_DETAIL_MAX + 1) }, known),
    ).toBeNull();
    expect(parseRendererMessage({ ...failed, value: 'x'.repeat(201) }, known)).toBeNull();
    expect(parseRendererMessage({ ...failed, reason: 'pwned' }, known)).toBeNull();
    expect(parseRendererMessage({ ...failed, code: 'pwned' }, known)).toBeNull();
  });

  it('accepts select and hover of known nodes only', () => {
    expect(parseRendererMessage({ kind: 'tc-design:select', v: 1, id: 'n2' }, known)).toEqual({
      kind: 'tc-design:select',
      v: 1,
      id: 'n2',
    });
    expect(parseRendererMessage({ kind: 'tc-design:hover', v: 1, id: null }, known)).toEqual({
      kind: 'tc-design:hover',
      v: 1,
      id: null,
    });
    expect(parseRendererMessage({ kind: 'tc-design:select', v: 1, id: 'n9' }, known)).toBeNull();
    expect(parseRendererMessage({ kind: 'tc-design:hover', v: 1, id: 'n9' }, known)).toBeNull();
  });

  it('accepts a text edit of a known node within the length cap', () => {
    const edit = { kind: 'tc-design:edit-text', v: 1, id: 'n1', text: 'Обновлено только что' };

    expect(parseRendererMessage(edit, known)).toEqual(edit);
    expect(parseRendererMessage({ ...edit, text: 'x'.repeat(DESIGN_EDIT_TEXT_MAX + 1) }, known)).toBeNull();
    expect(parseRendererMessage({ ...edit, text: 42 }, known)).toBeNull();
    expect(parseRendererMessage({ ...edit, id: 'n9' }, known)).toBeNull();
  });

  it('drops a renderer message that looks like a console one', () => {
    expect(parseRendererMessage(render, known)).toBeNull();
  });
});

describe('origin checks', () => {
  it('takes a renderer message only from its own frame at an opaque origin', () => {
    expect(isFromRenderer({ origin: 'null', fromFrame: true })).toBe(true);
    expect(isFromRenderer({ origin: 'null', fromFrame: false })).toBe(false);
    expect(isFromRenderer({ origin: 'https://console.example', fromFrame: true })).toBe(false);
  });

  it('takes a console message only from the parent on the renderer’s URL origin', () => {
    const own = 'https://console.example';

    expect(isFromConsole({ origin: own, fromParent: true, ownUrlOrigin: own })).toBe(true);
    expect(isFromConsole({ origin: own, fromParent: false, ownUrlOrigin: own })).toBe(false);
    expect(isFromConsole({ origin: 'https://evil.example', fromParent: true, ownUrlOrigin: own })).toBe(
      false,
    );
    expect(isFromConsole({ origin: 'null', fromParent: true, ownUrlOrigin: 'null' })).toBe(false);
  });
});

describe('isDesignId', () => {
  it.each(['n1', 'f-mac-running', 'a.b:c_d'])('accepts %s', (id) => expect(isDesignId(id)).toBe(true));
  it.each(['', '-n', 'a b', '<x>', 'x'.repeat(65), 5])('refuses %s', (id) =>
    expect(isDesignId(id)).toBe(false),
  );
});

describe('designNodeIdsOf', () => {
  const doc = {
    frames: [
      { id: 'f-other', root: { id: 'x1', children: [] } },
      {
        id: 'f-phone',
        root: {
          id: 'n1',
          children: [
            { id: 'n2', slots: { title: [{ id: 'n3' }] } },
            { id: '<bad>', children: [{ id: 'n4' }] },
            'not a node',
          ],
        },
      },
    ],
  };

  it('collects the frame’s ids through children and slots, and no other frame’s', () => {
    expect([...designNodeIdsOf(doc, 'f-phone')].sort()).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('is empty for an unknown frame or a document of another shape', () => {
    expect(designNodeIdsOf(doc, 'f-none').size).toBe(0);
    expect(designNodeIdsOf(null, 'f-phone').size).toBe(0);
    expect(designNodeIdsOf({ frames: 'x' }, 'f-phone').size).toBe(0);
  });

  it('stops at the node cap', () => {
    const children = Array.from({ length: DESIGN_BOXES_MAX + 10 }, (_, i) => ({ id: `n${i}` }));
    const ids = designNodeIdsOf({ frames: [{ id: 'f', root: { id: 'root', children } }] }, 'f');

    expect(ids.size).toBe(DESIGN_BOXES_MAX);
  });
});
