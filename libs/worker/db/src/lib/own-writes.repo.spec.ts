import { env } from 'cloudflare:test';
import { sha256Hex } from '@worker/core';
import { OwnWritesRepo, ownWriteContentHash, type OwnWrite } from './own-writes.repo';

function write(overrides: Partial<OwnWrite> = {}): OwnWrite {
  return {
    commentId: 1,
    repo: 'geeera/team-console',
    issueNumber: 7,
    kind: 'answer',
    bodyHash: 'hash-a',
    url: 'https://github.com/geeera/team-console/issues/7#issuecomment-1',
    createdAt: '2026-09-30T10:00:00.000Z',
    revision: null,
    ...overrides,
  };
}

describe('OwnWritesRepo', () => {
  const repo = new OwnWritesRepo(env.DB);

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM own_writes').run();
    await env.DB.prepare('DELETE FROM own_write_claims').run();
  });

  it('finds a recorded write by its body hash after `since`', async () => {
    await repo.record(write());
    await expect(
      repo.findRecentByHash('geeera/team-console', 7, 'hash-a', '2026-09-30T09:59:00.000Z'),
    ).resolves.toEqual(write());
  });

  it('finds the first answer bound to a revision, whenever it was written (#1323)', async () => {
    const revision = 'a'.repeat(64);
    await repo.record(write({ commentId: 1, revision, createdAt: '2026-09-30T10:00:00.000Z' }));
    await repo.record(
      write({ commentId: 2, revision, createdAt: '2026-10-30T10:00:00.000Z', bodyHash: 'hash-b' }),
    );
    await repo.record(write({ commentId: 3, revision: 'b'.repeat(64) }));
    await repo.record(write({ commentId: 4, kind: 'chat', revision: 'c'.repeat(64) }));
    await expect(repo.findByRevision('geeera/team-console', 7, revision)).resolves.toEqual(
      write({ commentId: 1, revision }),
    );
    await expect(repo.findByRevision('geeera/team-console', 8, revision)).resolves.toBeNull();
    await expect(repo.findByRevision('geeera/other', 7, revision)).resolves.toBeNull();
    await expect(repo.findByRevision('geeera/team-console', 7, 'c'.repeat(64))).resolves.toBeNull();
  });

  it('finds nothing at or before `since`, for another hash, issue or repository', async () => {
    await repo.record(write());
    await expect(
      repo.findRecentByHash('geeera/team-console', 7, 'hash-a', '2026-09-30T10:00:00.000Z'),
    ).resolves.toBeNull();
    await expect(
      repo.findRecentByHash('geeera/team-console', 7, 'hash-b', '2026-09-30T09:00:00.000Z'),
    ).resolves.toBeNull();
    await expect(
      repo.findRecentByHash('geeera/team-console', 8, 'hash-a', '2026-09-30T09:00:00.000Z'),
    ).resolves.toBeNull();
    await expect(
      repo.findRecentByHash('geeera/other', 7, 'hash-a', '2026-09-30T09:00:00.000Z'),
    ).resolves.toBeNull();
  });

  it('answers the latest of several writes with the same hash', async () => {
    await repo.record(write());
    await repo.record(write({ commentId: 2, createdAt: '2026-09-30T10:05:00.000Z' }));
    await expect(
      repo.findRecentByHash('geeera/team-console', 7, 'hash-a', '2026-09-30T09:00:00.000Z'),
    ).resolves.toMatchObject({ commentId: 2 });
  });

  it('keeps writes without a hash (chat) out of the replay lookup', async () => {
    await repo.record(write({ bodyHash: null }));
    const { results } = await env.DB.prepare('SELECT body_hash FROM own_writes').all();
    expect(results).toEqual([{ body_hash: null }]);
  });

  it('finds the answer the console wrote as a comment by its id alone, and nothing for another kind (#1327 S4)', async () => {
    await repo.record(write({ commentId: 9_900_000_001 }));
    await repo.record(write({ commentId: 9_900_000_002, kind: 'chat', bodyHash: null }));
    await expect(repo.answerOf(9_900_000_001)).resolves.toEqual(write({ commentId: 9_900_000_001 }));
    await expect(repo.answerOf(9_900_000_002)).resolves.toBeNull();
    await expect(repo.answerOf(9_900_000_003)).resolves.toBeNull();
  });

  const delivered = (commentId: number, body = 'Approved.', issueNumber = 7) => ({
    commentId,
    repo: 'geeera/team-console',
    issueNumber,
    body,
  });

  it('tells a comment the console wrote from any other', async () => {
    await repo.record(write({ commentId: 4242 }));
    await expect(repo.isOwnComment(delivered(4242), 0)).resolves.toBe(true);
    await expect(repo.isOwnComment(delivered(4243), 0)).resolves.toBe(false);
  });

  // #1131: the delivery can come before the record; the claim on the issue and body is already there.
  it('tells a comment the console is still writing by its unexpired claim on issue and body', async () => {
    await repo.claim(await ownWriteContentHash('geeera/team-console', 7, 'Approved.\n\nGo'), 1_000, 60_000);
    await expect(repo.isOwnComment(delivered(1, 'Approved.\n\nGo'), 2_000)).resolves.toBe(true);
    await expect(repo.isOwnComment(delivered(1, 'Approved.\r\n\r\nGo'), 2_000)).resolves.toBe(true);
    await expect(repo.isOwnComment(delivered(1, 'Approved.'), 2_000)).resolves.toBe(false);
    await expect(repo.isOwnComment(delivered(1, 'Approved.\n\nGo', 8), 2_000)).resolves.toBe(false);
    await expect(repo.isOwnComment(delivered(1, 'Approved.\n\nGo'), 61_000)).resolves.toBe(false);
  });

  it('keeps the content key apart from a team command replay key of the same text', async () => {
    // A team command's replay key hashes `repo, issue, kind, reason`; a comment reading `pause\n<reason>` is not it.
    await repo.claim(await sha256Hex('geeera/team-console\n7\npause\naway'), 1_000, 60_000);
    await expect(repo.isOwnComment(delivered(1, 'pause\naway'), 2_000)).resolves.toBe(false);
  });

  it('matches a body GitHub hands back trimmed of trailing whitespace', async () => {
    await repo.claim(await ownWriteContentHash('geeera/team-console', 7, 'Approved.\n'), 1_000, 60_000);
    await expect(repo.isOwnComment(delivered(1, 'Approved.'), 2_000)).resolves.toBe(true);
  });

  it('marks a write in flight without taking a claim from its holder, keeping the later expiry', async () => {
    const hash = await ownWriteContentHash('geeera/team-console', 7, 'Paused.');
    await repo.markInFlight(hash, 1_000, 60_000);
    await repo.markInFlight(hash, 2_000, 10_000);
    await expect(repo.isOwnComment(delivered(1, 'Paused.'), 60_999)).resolves.toBe(true);
    await repo.release(hash);
    await expect(repo.isOwnComment(delivered(1, 'Paused.'), 2_000)).resolves.toBe(false);
  });

  it('gives a claim to one holder until it is released or expires', async () => {
    await expect(repo.claim('hash-a', 1_000, 60_000)).resolves.toBe(true);
    await expect(repo.claim('hash-a', 2_000, 60_000)).resolves.toBe(false);
    await expect(repo.claim('hash-b', 2_000, 60_000)).resolves.toBe(true);
    await expect(repo.claim('hash-a', 61_000, 60_000)).resolves.toBe(true);
    await repo.release('hash-a');
    await expect(repo.claim('hash-a', 61_001, 60_000)).resolves.toBe(true);
  });
});
