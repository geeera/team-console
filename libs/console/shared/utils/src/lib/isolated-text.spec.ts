import { isolatedText } from './isolated-text';

describe('isolatedText', () => {
  it('wraps the text in a first-strong isolate and drops the controls that could break out of it', () => {
    expect(isolatedText('Mac')).toBe('\u2068Mac\u2069');
    expect(isolatedText('a\u2069\u202eb')).toBe('\u2068ab\u2069');
  });
});
