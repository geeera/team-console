import { markdownToPlainText, withoutInvisibles } from '@shared/plain-text';
import { maskSecretsInText } from '@shared/redaction';

export interface StoredText {
  readonly text: string;
  /** Cut at the bound. */
  readonly truncated: boolean;
  /** A secret shape was replaced by `[redacted:<kind>]`. */
  readonly masked: boolean;
}

/**
 * Free text as the log stores it (#1327 §6): invisibles removed, every secret shape masked (the writer cannot refuse,
 * so it masks, as #437's import does), then cut at `max` code points. `markdown` texts (a reason typed in a GitHub
 * comment) are flattened to plain text first, and masked before and after flattening, so emphasis marks inside a token
 * can neither hide it nor split it; the owner's words, titles and card texts are kept verbatim. What is stored is what
 * is shown; the API runs nothing more.
 */
export function storedTextOf(raw: string, max: number, markdown = false): StoredText {
  const first = maskSecretsInText(raw);
  const plain = markdown ? markdownToPlainText(first.text) : first.text;
  const second = maskSecretsInText(withoutInvisibles(plain));
  const points = Array.from(second.text);
  const truncated = points.length > max;
  return {
    text: truncated ? points.slice(0, max).join('') : second.text,
    truncated,
    masked: first.masked || second.masked,
  };
}
