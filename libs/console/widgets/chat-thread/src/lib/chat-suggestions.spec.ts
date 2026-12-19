import {
  applySuggestion,
  canApplySuggestion,
  CHAT_SUGGESTION_ACTION,
  type ChatSuggestionAction,
  type SuggestionComposer,
} from './chat-suggestions';

function composer(draft = ''): SuggestionComposer & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    hasDraft: () => draft.trim() !== '',
    fill: (text) => {
      calls.push(`fill:${text}`);
    },
    send: async () => {
      calls.push('send');
    },
  };
}

describe('applySuggestion', () => {
  it('fill puts the text in the composer and sends nothing', async () => {
    const target = composer();
    await applySuggestion(target, 'Что сейчас в работе?', 'fill');
    expect(target.calls).toEqual(['fill:Что сейчас в работе?']);
  });

  it('send fills the composer first, then sends it', async () => {
    const target = composer();
    await applySuggestion(target, 'Что сейчас в работе?', 'send');
    expect(target.calls).toEqual(['fill:Что сейчас в работе?', 'send']);
  });

  it('fills by default (#1532: the owner switches to send in one line)', () => {
    expect(CHAT_SUGGESTION_ACTION).toBe('fill');
  });

  it.each<ChatSuggestionAction>(['fill', 'send'])(
    "with the owner's own draft in the field, %s neither replaces it nor sends",
    async (action) => {
      const target = composer('Мой черновик');
      expect(canApplySuggestion(target)).toBe(false);
      await applySuggestion(target, 'Что сейчас в работе?', action);
      expect(target.calls).toEqual([]);
    },
  );

  it('a whitespace-only field counts as empty', async () => {
    const target = composer('  \n ');
    expect(canApplySuggestion(target)).toBe(true);
    await applySuggestion(target, 'Что сейчас в работе?', 'fill');
    expect(target.calls).toEqual(['fill:Что сейчас в работе?']);
  });
});
