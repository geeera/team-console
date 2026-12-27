import { readFirstLine } from './enrol-code';

/** `null` when no person can answer: a script or a pipe never accepts anything silently. */
export type Confirm = (question: string) => Promise<boolean | null>;

export function terminalConfirm(
  stdin: AsyncIterable<string | Buffer> & { readonly isTTY?: boolean },
  prompt: (text: string) => void,
): Confirm {
  return async (question) => {
    if (stdin.isTTY !== true) {
      return null;
    }
    prompt(question);
    return (await readFirstLine(stdin, undefined, 'the answer')).toLowerCase() === 'yes';
  };
}
