import { TestBed } from '@angular/core/testing';
import { DefaultTranspiler } from '@jsverse/transloco';
import { ConsoleTranspiler } from './console-transpiler';

const TRANSLATION = { 'app.name': 'Console', 'app.hello': 'Hello, {{ name }}' };

describe('ConsoleTranspiler', () => {
  let transpiler: ConsoleTranspiler;

  const render = (value: unknown, params: Record<string, unknown> = {}): unknown =>
    transpiler.transpile({ value, params, translation: TRANSLATION, key: 'k' });

  beforeEach(() => {
    transpiler = TestBed.runInInjectionContext(() => new ConsoleTranspiler());
  });

  describe('shows an inserted value exactly as written', () => {
    it.each([
      ['its own placeholder', { a: 'x {{a}} y', b: '2' }, 'x {{a}} y / 2'],
      ['another parameter’s name', { a: '{{b}}', b: '2' }, '{{b}} / 2'],
      [
        'a key of the catalogue',
        { a: '{{app.name}}', b: '{{ app.hello }}' },
        '{{app.name}} / {{ app.hello }}',
      ],
      ['two values naming each other', { a: '{{b}}', b: '{{a}}' }, '{{b}} / {{a}}'],
      ['replacement patterns', { a: "$& $1 $$ $` $'", b: '$<n>' }, "$& $1 $$ $` $' / $<n>"],
      ['braces that would join the text around them', { a: '{', b: '}}' }, '{ / }}'],
    ])('%s', (_name, params, expected) => {
      expect(render('{{a}} / {{b}}', params)).toBe(expected);
    });

    it('through a referenced key too', () => {
      expect(render('{{app.hello}}!', { name: '{{name}}' })).toBe('Hello, {{name}}!');
    });
  });

  describe('works as the library does otherwise', () => {
    it.each<[string, unknown, Record<string, unknown>]>([
      ['a placeholder with spaces, twice', '{{ a }} and {{a}}', { a: 'x' }],
      ['numbers, zero and an empty string', '{{n}}{{z}}[{{e}}]', { n: 3, z: 0, e: '' }],
      ['a missing, null or undefined value', '[{{a}}{{b}}{{c}}]', { b: null, c: undefined }],
      ['no parameters', 'Plain {{a}}', {}],
      ['a nested parameter', '{{ user.name }}', { user: { name: 'Ada' } }],
      ['a reference to another key', '{{app.name}}: {{app.hello}}', { name: 'Ada' }],
      [
        'an object',
        { title: 'T {{a}}', deep: { body: 'B {{b}}' } },
        { title: { a: 1 }, 'deep.body': { b: 2 } },
      ],
      ['a list', ['{{a}}', 'b'], { a: 1 }],
      ['a value that is no text', 7, {}],
      ['no value', undefined, {}],
    ])('%s', (_name, value, params) => {
      const library = TestBed.runInInjectionContext(() => new DefaultTranspiler());

      expect(render(value, params)).toEqual(
        library.transpile({ value, params, translation: TRANSLATION, key: 'k' }),
      );
    });
  });
});
