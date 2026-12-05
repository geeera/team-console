import { Injectable } from '@angular/core';
import { Translation, TranslocoLoader } from '@jsverse/transloco';
import { Observable, of, throwError } from 'rxjs';
import { KIT_COPY } from './kit-copy.generated';
import { isConsoleLang } from './languages';

/**
 * The design renderer only (#780): the kit's own copy (`ui.*`) of each language, inline. The renderer is one
 * self-contained document behind no lazy chunk, and the design's text is the document's, never a catalogue key.
 */
@Injectable({ providedIn: 'root' })
export class KitCopyLoader implements TranslocoLoader {
  getTranslation(lang: string): Observable<Translation> {
    return isConsoleLang(lang)
      ? of(KIT_COPY[lang])
      : throwError(() => new Error(`Unsupported language "${lang}"`));
  }
}
