import { applySuggestion, CHAT_SUGGESTION_ACTION, type SuggestionComposer } from './chat-suggestions';

function composer(): SuggestionComposer & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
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
});
