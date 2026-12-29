import { plainLineOf } from '@shared/plain-text';
import { maskSecretsInText } from '@shared/redaction';

/** A title, a check's name or a path is one line. */
const LINE_MAX_CODE_POINTS = 500;

/** One line of somebody else's text. Secrets are masked in the line as it is read, and before the cut. */
export function lineOf(text: string): string {
  const line = text.replace(/\s+/gu, ' ');
  return plainLineOf(maskSecretsInText(line).text, LINE_MAX_CODE_POINTS);
}
