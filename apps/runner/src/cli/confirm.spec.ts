import { Readable } from 'node:stream';
import { terminalConfirm } from './confirm';

describe('terminalConfirm (#1612)', () => {
  const asked: string[] = [];
  const answer = (text: string, isTTY: boolean) =>
    terminalConfirm(Object.assign(Readable.from([text]), { isTTY }), (question) => asked.push(question))(
      'Sure? ',
    );

  beforeEach(() => asked.splice(0));

  it.each([
    ['yes\n', true],
    ['YES\n', true],
    ['y\n', false],
    ['\n', false],
    ['no\n', false],
  ])('takes only a yes: %j', async (text, expected) => {
    await expect(answer(text, true)).resolves.toBe(expected);
    expect(asked).toEqual(['Sure? ']);
  });

  it('has no answer without a terminal, whatever was piped in', async () => {
    await expect(answer('yes\n', false)).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
});
