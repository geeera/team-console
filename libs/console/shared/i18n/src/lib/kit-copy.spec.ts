import { firstValueFrom } from 'rxjs';
import { KitCopyLoader } from './kit-copy-loader';
import { KIT_COPY } from './kit-copy.generated';
import en from './locales/en.json';
import ru from './locales/ru.json';

describe('KIT_COPY (the design renderer’s catalogue, #780)', () => {
  it('is exactly the `ui` namespace of each catalogue (rerun scripts/generate-kit-copy.mjs if not)', () => {
    expect(KIT_COPY).toEqual({ ru: { ui: ru.ui }, en: { ui: en.ui } });
  });

  it('is handed out by KitCopyLoader, and nothing for a language the console does not ship', async () => {
    const loader = new KitCopyLoader();

    expect(await firstValueFrom(loader.getTranslation('en'))).toEqual({ ui: en.ui });
    await expect(firstValueFrom(loader.getTranslation('de'))).rejects.toThrowError(
      'Unsupported language "de"',
    );
  });
});
