import { plainLineOf } from '@shared/plain-text';
import { maskSecretsInText } from '@shared/redaction';

/** A title, a check's name or a path is one line. */
const LINE_MAX_CODE_POINTS = 500;

/** One line of somebody else's text: secrets masked before the cut, so no cut hides half of one. */
export const lineOf = (text: string): string =>
  plainLineOf(maskSecretsInText(text).text, LINE_MAX_CODE_POINTS);
