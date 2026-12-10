import { webcrypto } from 'node:crypto';
import type { OwnerQuestionDto } from '@shared/contracts';
import { ownerQuestionsRevisionOf } from '@shared/owner-grammar';

// #1323: the client echoes the server's `ownerQuestionsRevision`; this proves the shared digest runs in the console's
// build on the standard Web Crypto API and gives the same hex as the grammar's fixture (`revisions["two questions,
// en"]`). jsdom has no SubtleCrypto (a browser has it in a secure context, which the PWA always is), so the test
// lends it the platform's own.

const CARD: readonly OwnerQuestionDto[] = [
  {
    number: 1,
    text: 'Which storage do we use?',
    options: [
      { letter: 'a', text: 'Cloudflare R2, free up to 10 GB', recommended: true },
      { letter: 'b', text: 'Self-hosted SeaweedFS', recommended: false },
    ],
  },
  {
    number: 2,
    text: 'Who can answer from the phone?',
    options: [
      { letter: 'a', text: 'The owner only', recommended: true },
      { letter: 'b', text: 'The owner and an approver', recommended: false },
    ],
  },
];

describe('ownerQuestionsRevisionOf in the browser', () => {
  beforeEach(() => {
    if (globalThis.crypto.subtle === undefined) {
      vi.stubGlobal('crypto', webcrypto);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives the revision the server puts on the card', async () => {
    expect(await ownerQuestionsRevisionOf(CARD)).toBe(
      '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36',
    );
  });
});
