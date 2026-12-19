/**
 * Suggested first messages over an empty thread (#1532, UX audit C2): fixed copy, an owner's usual first questions
 * to the PM. Their order is the chips' order.
 */
export const CHAT_SUGGESTION_KEYS = [
  'chat.suggest.status',
  'chat.suggest.blockers',
  'chat.suggest.nextSprint',
  'chat.suggest.demo',
] as const;

/** What tapping a suggestion does: `fill` puts it in the composer for the owner to edit; `send` also sends it. */
export type ChatSuggestionAction = 'fill' | 'send';

/**
 * The one switch for the chips (owner's call, #1532): `fill` until the owner asks for `send`. Changing this line is
 * the whole change; `ChatThread.suggestionAction` reads it as its default.
 */
export const CHAT_SUGGESTION_ACTION: ChatSuggestionAction = 'fill';

/** The part of the composer a suggestion drives. */
export interface SuggestionComposer {
  /** Whether the field holds text the owner wrote (anything but whitespace). */
  hasDraft(): boolean;
  fill(text: string): void;
  send(): Promise<void>;
}

/** Whether a suggestion may act now: never over the owner's own draft, whichever the action. */
export function canApplySuggestion(composer: SuggestionComposer): boolean {
  return !composer.hasDraft();
}

/**
 * Hands `text` to the composer as `action` says: always filled first, so a send goes through the persisted draft.
 * Over a draft it does nothing at all — a script-set value cannot be undone, so the owner's words would be lost.
 */
export async function applySuggestion(
  composer: SuggestionComposer,
  text: string,
  action: ChatSuggestionAction,
): Promise<void> {
  if (!canApplySuggestion(composer)) {
    return;
  }
  composer.fill(text);
  if (action === 'send') {
    await composer.send();
  }
}
