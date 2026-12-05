import { firstValueFrom } from 'rxjs';
import { KitCopyLoader } from './kit-copy-loader';
import { KIT_COPY } from './kit-copy.generated';
import { CONSOLE_LANGS } from './languages';
import { loadCatalogue } from './lazy-translation-loader';

describe('KIT_COPY (the design renderer’s catalogue, #780)', () => {
  it.each(CONSOLE_LANGS)(
    'is exactly the `ui` namespace of the %s catalogue (rerun scripts/generate-kit-copy.mjs if not)',
    async (lang) => {
      const catalogue = (await firstValueFrom(loadCatalogue(lang))) as { readonly ui: unknown };

      expect(KIT_COPY[lang]).toEqual({ ui: catalogue.ui });
    },
  );

  it('holds every language of the console and nothing else', () => {
    expect(Object.keys(KIT_COPY).sort()).toEqual([...CONSOLE_LANGS].sort());
  });

  it('is handed out by KitCopyLoader, and nothing for a language the console does not ship', async () => {
    const loader = new KitCopyLoader();

    expect(await firstValueFrom(loader.getTranslation('ru'))).toEqual(KIT_COPY.ru);
    await expect(firstValueFrom(loader.getTranslation('de'))).rejects.toThrowError(
      'Unsupported language "de"',
    );
  });
});
