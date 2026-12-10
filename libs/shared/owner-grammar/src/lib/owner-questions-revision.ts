import type { OwnerQuestionDto } from '@shared/contracts';

/**
 * The revision of an owner-question set (#1323): what binds an answer to the exact questions, options and
 * recommendations the owner saw. Computed from the card's DTO (bounded plain text), never from the raw markdown, by
 * the read models (the item's `ownerQuestionsRevision`) and again by the server from the live body before every write.
 * `fixtures/owner-decisions.json` pins canonical form and digest for the plugin's port
 * (`hashlib.sha256(canonical.encode()).hexdigest()`).
 */

function nfc(text: string): string {
  return text.normalize('NFC');
}

/**
 * The canonical reading: `[number, text, [[letter, text, recommended ? 1 : 0], …]]` per question, as JSON. Arrays,
 * not objects, so no key order can ever matter; texts in NFC, so a composed and a decomposed letter read the same.
 */
export function ownerQuestionsCanonicalOf(questions: readonly OwnerQuestionDto[]): string {
  return JSON.stringify(
    questions.map((question) => [
      question.number,
      nfc(question.text),
      question.options.map((option) => [option.letter, nfc(option.text), option.recommended ? 1 : 0]),
    ]),
  );
}

/** Lowercase hex SHA-256 of the UTF-8 canonical reading; Web Crypto, so it runs in Workers, browsers and Node alike. */
export async function ownerQuestionsRevisionOf(questions: readonly OwnerQuestionDto[]): Promise<string> {
  const bytes = new TextEncoder().encode(ownerQuestionsCanonicalOf(questions));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
