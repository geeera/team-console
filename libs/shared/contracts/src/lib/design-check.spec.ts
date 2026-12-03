import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  UNSAFE_TEXT,
  checkDesignDoc,
  parseDesignDoc,
  type DesignDocCheck,
  type DesignDocReasonCode,
} from './design-check';
import {
  DESIGN_DOC_MAX_BYTES,
  DESIGN_DOC_MAX_DEPTH,
  DESIGN_DOC_MAX_NODES,
  designChildrenOf,
  type DesignNode,
} from './design-doc';

const FIXTURES = join(import.meta.dirname, '../../fixtures/design');
const fixtureNames = readdirSync(FIXTURES).filter((file) => file.endsWith('.design.json'));
const fixtureText = (file: string): string => readFileSync(join(FIXTURES, file), 'utf8');

// The specs break documents on purpose, member by member: an untyped tree is the honest type for that.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const sample = (): Json => JSON.parse(fixtureText('every-node.design.json')) as Json;

/** The first frame's root, a grid of [stack, Card]. */
const rootOf = (doc: Json): Json => doc['frames'][0]['root'];
const stackOf = (doc: Json): Json => rootOf(doc)['children'][0];
const cardOf = (doc: Json): Json => rootOf(doc)['children'][1];
const textOf = (doc: Json): Json => stackOf(doc)['children'][0];

function reasonOf(result: DesignDocCheck): { code: DesignDocReasonCode; path: string; value?: string } {
  if (result.ok) throw new Error('expected the document to be refused');
  const { code, path, value } = result.reason;
  return value === undefined ? { code, path } : { code, path, value };
}

function refused(edit: (doc: Json) => void): ReturnType<typeof reasonOf> {
  const doc = sample();
  edit(doc);
  return reasonOf(checkDesignDoc(doc));
}

function countNodes(node: DesignNode): number {
  return 1 + designChildrenOf(node).reduce((sum, child) => sum + countNodes(child), 0);
}

describe('checkDesignDoc', () => {
  it('finds the golden fixtures', () => {
    expect(fixtureNames).toEqual(
      expect.arrayContaining([
        '781-team-graph.design.json',
        '688-settings-team.design.json',
        '1042-start-stop.design.json',
        'every-node.design.json',
      ]),
    );
  });

  it.each(fixtureNames)('accepts the golden fixture %s', (file) => {
    const result = parseDesignDoc(fixtureText(file));
    expect(result.ok ? 'ok' : result.reason).toBe('ok');
  });

  it("answers a checked copy, never the caller's object", () => {
    const doc = sample();
    const result = checkDesignDoc(doc);
    expect(result.ok && result.doc).toEqual(doc);
    expect(result.ok && result.doc).not.toBe(doc);
    if (result.ok) expect(result.doc.frames.map((frame) => countNodes(frame.root))).toEqual([8, 2]);
  });

  describe('the document', () => {
    it('refuses a value that is not an object', () => {
      expect(reasonOf(checkDesignDoc([]))).toEqual({ code: 'shape', path: '' });
      expect(reasonOf(checkDesignDoc(null))).toEqual({ code: 'shape', path: '' });
    });

    it('refuses another schema before anything else', () => {
      expect(refused((doc) => ((doc['schema'] = 'tc-design/v2'), (doc['extra'] = 1)))).toEqual({
        code: 'schema',
        path: 'schema',
        value: 'tc-design/v2',
      });
    });

    it('refuses an unknown member', () => {
      expect(refused((doc) => (doc['css'] = 'body{}'))).toEqual({ code: 'shape', path: 'css', value: 'css' });
    });

    it.each([
      ['issue', 0],
      ['issue', 1.5],
      ['issue', '781'],
      ['round', 'round-2'],
      ['round', 'v0'],
      ['title', ''],
      ['title', 'x'.repeat(201)],
      ['frames', []],
    ])('refuses %s = %j', (key, value) => {
      expect(refused((doc) => (doc[key] = value))).toEqual({ code: 'shape', path: key });
    });

    it('refuses control characters in text', () => {
      expect(refused((doc) => (doc['title'] = 'a\u001b[31mb'))).toEqual({ code: 'shape', path: 'title' });
    });

    it('counts code points, not UTF-16 units', () => {
      const doc = sample();
      doc['title'] = '😀'.repeat(200);
      expect(checkDesignDoc(doc).ok).toBe(true);
    });

    it('refuses a picked variant no frame has', () => {
      expect(refused((doc) => (doc['picked'] = 'bold'))).toEqual({
        code: 'unknown-variant',
        path: 'picked',
        value: 'bold',
      });
    });
  });

  describe('frames', () => {
    it('refuses a duplicate frame id', () => {
      expect(refused((doc) => (doc['frames'][1]['id'] = 'f-quiet'))).toEqual({
        code: 'duplicate-id',
        path: 'frames[1].id',
        value: 'f-quiet',
      });
    });

    it.each([
      ['device', 'tablet', 'frames[0].device'],
      ['device', { w: 100, h: 768 }, 'frames[0].device.w'],
      ['device', { w: 1024, h: 768, d: 2 }, 'frames[0].device.d'],
      ['themes', ['light', 'light'], 'frames[0].themes'],
      ['themes', ['sepia'], 'frames[0].themes[0]'],
      ['state', 'Running', 'frames[0].state'],
      ['variant', '', 'frames[0].variant'],
    ])('refuses %s = %j', (key, value, path) => {
      const reason = refused((doc) => (doc['frames'][0][key] = value));
      expect(reason).toMatchObject({ code: 'shape', path });
    });

    it('refuses a root that is not a layout block', () => {
      expect(refused((doc) => (doc['frames'][0]['root'] = textOf(doc)))).toEqual({
        code: 'shape',
        path: 'frames[0].root.type',
      });
    });
  });

  describe('nodes', () => {
    it('refuses an id used twice across frames', () => {
      expect(refused((doc) => (doc['frames'][1]['root']['id'] = 'g1'))).toEqual({
        code: 'duplicate-id',
        path: 'frames[1].root.id',
        value: 'g1',
      });
    });

    it('refuses an unknown node type', () => {
      expect(refused((doc) => (textOf(doc)['type'] = 'html'))).toEqual({
        code: 'shape',
        path: 'frames[0].root.children[0].children[0].type',
        value: 'html',
      });
    });

    it('refuses a member another node type has', () => {
      expect(refused((doc) => (textOf(doc)['props'] = {}))).toMatchObject({ code: 'shape', value: 'props' });
    });

    it('refuses a raw value where a token belongs', () => {
      expect(refused((doc) => (stackOf(doc)['layout']['gap'] = '12px'))).toEqual({
        code: 'unknown-token',
        path: 'frames[0].root.children[0].layout.gap',
        value: '12px',
      });
      expect(refused((doc) => (textOf(doc)['color'] = '#ff0000'))).toMatchObject({
        code: 'unknown-token',
        value: '#ff0000',
      });
      expect(refused((doc) => (textOf(doc)['style'] = 'huge'))).toMatchObject({
        code: 'unknown-token',
        value: 'huge',
      });
      expect(refused((doc) => (rootOf(doc)['layout']['surface'] = 'red'))).toMatchObject({
        code: 'unknown-token',
      });
    });

    it('refuses an incomplete or extended stack layout', () => {
      expect(refused((doc) => delete stackOf(doc)['layout']['wrap'])).toEqual({
        code: 'shape',
        path: 'frames[0].root.children[0].layout.wrap',
      });
      expect(refused((doc) => (stackOf(doc)['layout']['width'] = 300))).toMatchObject({
        code: 'shape',
        value: 'width',
      });
    });

    it.each([[[]], [[0]], [[1.5]], [Array(13).fill(1)]])('refuses grid columns %j', (columns) => {
      expect(refused((doc) => (rootOf(doc)['layout']['columns'] = columns))).toMatchObject({ code: 'shape' });
    });

    it('refuses an empty slot label', () => {
      expect(refused((doc) => (stackOf(doc)['children'][2]['label'] = '  '))).toMatchObject({
        code: 'shape',
      });
    });
  });

  describe('components', () => {
    it('refuses a component off the registry, prototype names included', () => {
      for (const name of ['Foo', 'toString', '__proto__', 'constructor']) {
        expect(refused((doc) => (cardOf(doc)['component'] = name))).toEqual({
          code: 'unknown-component',
          path: 'frames[0].root.children[1].component',
          value: name,
        });
      }
    });

    it('refuses a prop the component does not declare', () => {
      expect(refused((doc) => (cardOf(doc)['props']['onClick'] = 'alert(1)'))).toEqual({
        code: 'unknown-prop',
        path: 'frames[0].root.children[1].props.onClick',
        value: 'onClick',
      });
    });

    it('refuses a __proto__ prop from parsed JSON', () => {
      const text = fixtureText('every-node.design.json').replace(
        '"stamp": "positive"',
        '"__proto__": {"x": 1}',
      );
      expect(reasonOf(parseDesignDoc(text))).toMatchObject({ code: 'unknown-prop', value: '__proto__' });
    });

    it.each([
      ['an enum value off its options', (doc: Json) => (cardOf(doc)['props']['stamp'] = 'gold')],
      ['a bool as a string', (doc: Json) => (cardOf(doc)['props']['flush'] = 'true')],
      ['text as a number', (doc: Json) => (cardOf(doc)['children'][0]['props']['label'] = 5)],
      ['a number out of range', (doc: Json) => (doc['frames'][1]['root']['children'][0]['props']['max'] = 0)],
      [
        'a fraction for an integer',
        (doc: Json) => (doc['frames'][1]['root']['children'][0]['props']['value'] = 1.5),
      ],
    ])('refuses %s', (_, edit) => {
      expect(refused(edit)).toMatchObject({ code: 'bad-prop' });
    });

    it('refuses text props over the label limit', () => {
      expect(
        refused((doc) => (cardOf(doc)['children'][0]['props']['label'] = 'x'.repeat(201))),
      ).toMatchObject({
        code: 'shape',
      });
    });

    it('refuses children on a component that takes none', () => {
      expect(refused((doc) => (cardOf(doc)['children'][0]['children'] = []))).toEqual({
        code: 'children-not-allowed',
        path: 'frames[0].root.children[1].children[0].children',
        value: 'Chip',
      });
    });

    it('accepts a component with no props at all', () => {
      const doc = sample();
      cardOf(doc)['props'] = {};
      expect(checkDesignDoc(doc).ok).toBe(true);
    });
  });

  describe('slots', () => {
    it('walks slot children before default children', () => {
      const result = checkDesignDoc(sample());
      if (!result.ok) throw new Error('sample must pass');
      const card = result.doc.frames[0]?.root.children[1];
      if (card === undefined) throw new Error('sample has a card');
      expect(designChildrenOf(card).map((node) => node.id)).toEqual(['t3', 'c2']);
    });

    it('refuses a slot the component does not have', () => {
      expect(refused((doc) => (cardOf(doc)['slots']['footer'] = []))).toEqual({
        code: 'unknown-slot',
        path: 'frames[0].root.children[1].slots.footer',
        value: 'footer',
      });
    });

    it('refuses slots on a component without any, and a slot that is not a list', () => {
      const chip = (doc: Json): Json => cardOf(doc)['children'][0];
      expect(refused((doc) => (chip(doc)['slots'] = { title: [] }))).toMatchObject({ code: 'unknown-slot' });
      expect(refused((doc) => (cardOf(doc)['slots']['title'] = {}))).toMatchObject({ code: 'shape' });
    });

    it('checks ids inside slots against the whole document', () => {
      expect(refused((doc) => (cardOf(doc)['slots']['title'][0]['id'] = 't1'))).toMatchObject({
        code: 'duplicate-id',
        value: 't1',
      });
    });
  });

  describe('unsafe text', () => {
    it.each([
      ['<script>alert(1)</script>', 'text'],
      ['<img src=x onerror=alert(1)>', 'text'],
      ['</div>', 'text'],
      ['javascript:alert(1)', 'text'],
      ['data:text/html;base64,PGI+', 'text'],
      ['http://example.com', 'text'],
      ['ftp://example.com/file', 'text'],
      ['_http://example.com', 'text'],
      ['1http://example.com', 'text'],
      ['xhttps://example.com', 'text'],
      ['see https://a.test and http://b.test', 'text'],
      ['background: url(https://x.test/a.png)', 'text'],
      ['.a { color: red; }', 'text'],
      ['@import "x.css"', 'text'],
    ])('refuses %j in text', (value) => {
      expect(refused((doc) => (textOf(doc)['text'] = value))).toEqual({
        code: 'unsafe-text',
        path: 'frames[0].root.children[0].children[0].text',
      });
    });

    it('refuses it in names, titles and text props too', () => {
      expect(refused((doc) => (doc['title'] = '<b>x</b>'))).toMatchObject({
        code: 'unsafe-text',
        path: 'title',
      });
      expect(refused((doc) => (stackOf(doc)['name'] = 'http://x.test'))).toMatchObject({
        code: 'unsafe-text',
      });
      expect(refused((doc) => (cardOf(doc)['children'][0]['props']['label'] = '<i>'))).toMatchObject({
        code: 'unsafe-text',
      });
    });

    // A text of the longest allowed length, shaped against each pattern's runs (the #1188 ReDoS case first).
    const worst = [
      '{' + ':'.repeat(1000) + ';'.repeat(999),
      '{' + ':;'.repeat(999),
      '{' + 'a'.repeat(1999),
      '<a' + ' '.repeat(1998),
      'a:'.repeat(1000),
      'a'.repeat(1999) + ':',
      'url'.repeat(666),
      'data:a'.repeat(333),
      'a://'.repeat(500),
      'a'.repeat(1996) + '://',
    ];

    it.each(UNSAFE_TEXT.map(({ what }, index) => [what, index] as const))(
      'checks for %s in linear time',
      (_, index) => {
        const { test } = UNSAFE_TEXT[index] ?? { test: () => false };
        const started = performance.now();
        for (const text of worst) test(text);
        expect(performance.now() - started).toBeLessThan(50);
      },
    );

    it('refuses a value that is not plain data', () => {
      const doc = sample();
      doc['frames'][0]['root']['children'][0]['children'][0]['toJSON'] = () => 'x';
      expect(reasonOf(checkDesignDoc(doc))).toEqual({ code: 'shape', path: '' });
    });

    it.each([
      'https://github.com/geeera/team-console/pull/455',
      'a < b and c > d',
      '#412 Ширина доски · 18 мин',
      'Обновлено 15:11; шаг 3/20',
      'цвет #ff0000 в тексте — просто текст',
      '{n} задач',
    ])('accepts ordinary text %j', (value) => {
      const doc = sample();
      textOf(doc)['text'] = value;
      expect(checkDesignDoc(doc).ok).toBe(true);
    });
  });

  describe('limits', () => {
    const leaf = (id: string): Json => ({ id, type: 'slot', label: 'x' });

    it(`refuses more than ${DESIGN_DOC_MAX_NODES} nodes`, () => {
      const reason = refused((doc) => {
        stackOf(doc)['children'] = Array.from({ length: DESIGN_DOC_MAX_NODES }, (_, i) => leaf(`n${i}`));
      });
      expect(reason.code).toBe('too-many-nodes');
    });

    it(`refuses nesting deeper than ${DESIGN_DOC_MAX_DEPTH}`, () => {
      const reason = refused((doc) => {
        let parent = cardOf(doc);
        for (let i = 0; i < DESIGN_DOC_MAX_DEPTH; i += 1) {
          const next = { id: `d${i}`, type: 'component', component: 'Card', props: {}, children: [] };
          parent['children'] = [next];
          parent = next;
        }
      });
      expect(reason.code).toBe('too-deep');
    });

    it('refuses a file over the byte limit before parsing it', () => {
      const text = fixtureText('every-node.design.json').replace(
        '"Каждый вид блока"',
        `"${'я'.repeat(DESIGN_DOC_MAX_BYTES / 2)}"`,
      );
      expect(reasonOf(parseDesignDoc(text))).toEqual({ code: 'too-large', path: '' });
    });

    it('refuses a parsed value over the byte limit too', () => {
      const doc = sample();
      for (let i = 0; i < 300; i += 1) {
        stackOf(doc)['children'].push({
          id: `big${i}`,
          type: 'text',
          text: 'я'.repeat(1000),
          style: 'body',
          color: 'text',
        });
      }
      expect(reasonOf(checkDesignDoc(doc))).toEqual({ code: 'too-large', path: '' });
    });

    it('answers a reason, never a stack overflow, for absurd nesting', () => {
      const text = '{"schema":"tc-design/v1","frames":' + '['.repeat(100_000) + ']'.repeat(100_000) + '}';
      expect(reasonOf(parseDesignDoc(text)).code).toMatch(/^(shape|too-deep)$/);
      let deep: unknown[] = [];
      const value = { schema: 'tc-design/v1', frames: deep };
      for (let i = 0; i < 100_000; i += 1) {
        const next: unknown[] = [];
        deep.push(next);
        deep = next;
      }
      expect(reasonOf(checkDesignDoc(value)).code).toMatch(/^(shape|too-deep)$/);
    });

    it(`refuses one children list of more than ${DESIGN_DOC_MAX_NODES} as too many nodes`, () => {
      const reason = refused((doc) => {
        stackOf(doc)['children'] = Array.from({ length: DESIGN_DOC_MAX_NODES + 1 }, (_, i) => leaf(`m${i}`));
      });
      expect(reason).toEqual({ code: 'too-many-nodes', path: 'frames[0].root.children[0].children' });
    });

    it('refuses an array with holes', () => {
      const reason = refused((doc) => {
        const children: unknown[] = [];
        children[1] = leaf('hole');
        stackOf(doc)['children'] = children;
      });
      expect(reason).toEqual({ code: 'shape', path: 'frames[0].root.children[0].children[0]' });
    });

    it('refuses text that is not JSON', () => {
      expect(reasonOf(parseDesignDoc('{"schema": '))).toEqual({ code: 'not-json', path: '' });
    });
  });
});
