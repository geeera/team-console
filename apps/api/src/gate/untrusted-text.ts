import { boundedPlainText } from '@shared/plain-text';
import { maskSecretsInText } from '@shared/redaction';

/** A title, a check's name or a path is one line. */
const LINE_MAX_CODE_POINTS = 500;

/** The author's text as a model may read it: secrets masked before the cut, so no cut hides half of one. */
export function cleanedText(
  text: string,
  max: number,
): { readonly text: string; readonly truncated: boolean } {
  return boundedPlainText(maskSecretsInText(text).text, max) ?? { text: '', truncated: false };
}

export const lineOf = (text: string): string =>
  cleanedText(text.replace(/\s+/gu, ' '), LINE_MAX_CODE_POINTS).text;
