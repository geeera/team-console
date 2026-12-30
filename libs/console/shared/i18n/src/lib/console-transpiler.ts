import { Injectable } from '@angular/core';
import { DefaultTranspiler, getValue, type TranslocoTranspiler } from '@jsverse/transloco';

type TranspileParams = Parameters<TranslocoTranspiler['transpile']>[0];

/**
 * Transloco's own transpiler, but for one rule: an inserted value is shown exactly as written. A name or a title is
 * data, so only the catalogue's text is read for placeholders. Objects, lists, references to another key and
 * placeholders without a value work as in the library.
 */
@Injectable()
export class ConsoleTranspiler extends DefaultTranspiler {
  override transpile(input: TranspileParams): unknown {
    const text: unknown = input.value;
    if (typeof text !== 'string') {
      return super.transpile(input);
    }
    // One pass over the text; a replacer function also keeps `$&` and the like literal.
    return text.replace(this.interpolationMatcher, (_placeholder, name: string) =>
      this.insertedText(name.trim(), input),
    );
  }

  private insertedText(name: string, { params = {}, translation, key }: TranspileParams): string {
    const param: unknown = getValue(params, name);
    if (param !== undefined && param !== null) {
      return String(param);
    }
    const referenced: unknown = translation[name];
    return referenced === undefined || referenced === null
      ? ''
      : String(this.transpile({ value: referenced, params, translation, key }));
  }
}
