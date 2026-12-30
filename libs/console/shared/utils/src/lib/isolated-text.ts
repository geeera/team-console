import { withoutInvisibles } from '@shared/plain-text';

/**
 * Free text for a sentence (#775, R-INT-7): invisible and bidi controls dropped, then wrapped in a first-strong isolate,
 * so a right-to-left name or message never reorders the words around it. Text only, never markup.
 */
export function isolatedText(text: string): string {
  return `\u2068${withoutInvisibles(text)}\u2069`;
}
