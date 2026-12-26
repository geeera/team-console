import {
  catalogueProblemsOf,
  IDENTICAL_COPY_ALLOWED,
  IDENTICAL_COPY_ALLOWED_IN,
  unsupportedPluralCategoriesOf,
} from './catalogue-parity';
import { CONSOLE_LANGS, DEFAULT_LANG, intlLocaleOf } from './languages';
import { loadCatalogue } from './lazy-translation-loader';
import { firstValueFrom } from 'rxjs';

const ref = {
  a: { title: 'Hello {{name}}', n: { one: '1', few: '2', many: '5', other: 'x' } },
  z: 'A long sentence here',
};

describe('catalogueProblemsOf', () => {
  it('accepts a complete copy', () => {
    const copy = {
      a: { title: 'Привет {{ name }}', n: { one: 'a', few: 'b', many: 'c', other: 'd' } },
      z: 'Длинное предложение',
    };
    expect(catalogueProblemsOf(ref, copy)).toEqual([]);
  });

  it('names a missing, extra, empty, param-less, untranslated and plural-short key', () => {
    const copy = { a: { title: 'Hallo', n: { one: 'a', other: '' } }, z: 'A long sentence here', extra: 'x' };
    expect(catalogueProblemsOf(ref, copy)).toEqual(
      expect.arrayContaining([
        'params differ: a.title',
        'missing: a.n.few',
        'missing: a.n.many',
        'empty: a.n.other',
        'left as the reference: z',
        'extra: extra',
        'plural category few missing: a.n',
      ]),
    );
  });

  it('lets an allow-listed key match the reference', () => {
    const copy = { a: { title: 'Hi {{name}}', n: ref.a.n }, z: 'A long sentence here' };
    expect(catalogueProblemsOf(ref, copy, { allowIdentical: ['z', 'a.n.one'] })).toEqual([]);
  });
});

describe('every console language', () => {
  it.each(CONSOLE_LANGS.filter((lang) => lang !== DEFAULT_LANG))(
    'has a complete %s catalogue next to the reference copy',
    async (lang) => {
      const reference = await firstValueFrom(loadCatalogue(DEFAULT_LANG));
      const copy = await firstValueFrom(loadCatalogue(lang));
      expect(
        catalogueProblemsOf(reference, copy, {
          allowIdentical: [...IDENTICAL_COPY_ALLOWED, ...(IDENTICAL_COPY_ALLOWED_IN[lang] ?? [])],
        }),
      ).toEqual([]);
    },
  );

  it.each([...CONSOLE_LANGS])('needs no plural category the catalogue cannot spell: %s', (lang) => {
    expect(unsupportedPluralCategoriesOf(intlLocaleOf(lang))).toEqual([]);
  });
});

// A refusal that sends the owner to another screen names it as the shell's own navigation does.
describe('screen names inside the copy', () => {
  it.each([...CONSOLE_LANGS])(
    'the budget-stop refusal names the needs-you screen by its title: %s',
    async (lang) => {
      const copy = (await firstValueFrom(loadCatalogue(lang))) as {
        shell: { needsYou: string };
        chat: { command: { refused: { 'budget-stop': string } } };
      };
      expect(copy.chat.command.refused['budget-stop']).toContain(copy.shell.needsYou);
    },
  );
});
