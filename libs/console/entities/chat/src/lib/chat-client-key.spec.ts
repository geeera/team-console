import { isChatClientKey, isUlid } from '@shared/contracts';
import { newChatClientKey } from './chat-client-key';

describe('newChatClientKey', () => {
  it('mints a ULID the contract accepts as a client key', () => {
    const key = newChatClientKey();
    expect(key).toHaveLength(26);
    expect(isUlid(key)).toBe(true);
    expect(isChatClientKey(key)).toBe(true);
  });

  it('encodes the time in the first ten characters, so keys sort by when the send started', () => {
    const zero = () => new Uint8Array(10);
    expect(newChatClientKey(0, zero)).toBe('00000000000000000000000000');
    // The ULID spec's own vector for the largest time: 2^48 - 1.
    expect(newChatClientKey(281_474_976_710_655, zero).slice(0, 10)).toBe('7ZZZZZZZZZ');
    expect(newChatClientKey(1_000, zero) < newChatClientKey(2_000, zero)).toBe(true);
  });

  it('differs between two sends started in the same millisecond', () => {
    const now = Date.now();
    expect(newChatClientKey(now)).not.toBe(newChatClientKey(now));
  });
});
