import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, PROBLEM_TYPE_PREFIX, PUSH_LANGUAGES } from '@shared/contracts';
import {
  installationEvent,
  installationRepositoriesEvent,
  issueCommentEvent,
  issuesEvent,
  PULL_HEAD_SHA,
  pingEvent,
  pullRequestEvent,
  pushEvent,
  releaseEvent,
  workflowRunEvent,
} from '../testing/payloads';
import {
  RecordingPushSender,
  linkOf,
  subscribeFakeDevice,
  testVapidBindings,
  TEST_WEBHOOK_SECRET,
  cacheEpochOf,
  deliver,
  deliveryCount,
  linkInstallation,
  nextDeliveryId,
  repoIdOf,
  resetDatabase,
  seedAccount,
  seedMember,
  seedProject,
  signatureOf,
} from '../testing/webhook-kit';
import { PUSH_COPY } from '@worker/push';
import { FakePushService } from '@worker/push/testing';
import { createHooksApp } from '../app';
import { WEBHOOK_BODY_MAX_BYTES } from '../github/body';

const question = (): Record<string, unknown> => issuesEvent('opened', { labels: ['kind:question'] });

async function accessLostAt(slug: string): Promise<string | null | undefined> {
  const row = await env.DB.prepare('SELECT access_lost_at FROM projects WHERE slug = ?1')
    .bind(slug)
    .first<{ access_lost_at: string | null }>();
  return row?.access_lost_at;
}

beforeEach(async () => {
  await resetDatabase();
  await seedProject('storify', 'geeera/storify', { displayName: 'Storify' });
});

describe('POST /hooks/github — secret configuration (threat model row 1)', () => {
  // HMAC-SHA256 with an empty key, computed outside workerd (Web Crypto refuses a zero-length HMAC key).
  const bodySignedWithEmptyKey = '{"action":"opened","repository":{"full_name":"geeera/storify"}}';
  const emptyKeySignature = 'sha256=c1ffcdcc6318f324c51d6026ea06e84268a40134fc635c281f9b36534adbab73';

  it.each([
    ['missing', undefined],
    ['empty', ''],
  ])(
    'answers 503 webhook-misconfigured when WEBHOOK_SECRET is %s, even for a body signed with ""',
    async (_n, value) => {
      const { response } = await deliver(bodySignedWithEmptyKey, {
        env: { WEBHOOK_SECRET: value },
        signature: emptyKeySignature,
      });

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        type: `${PROBLEM_TYPE_PREFIX}webhook-misconfigured`,
      });
      expect(await deliveryCount()).toBe(0);
    },
  );

  it('accepts the previous secret during a rotation and only the current one otherwise', async () => {
    const rotating = { WEBHOOK_SECRET: 'new-key', WEBHOOK_SECRET_PREVIOUS: TEST_WEBHOOK_SECRET };
    expect((await deliver(question(), { env: rotating })).response.status).toBe(202);
    const current = await deliver(issuesEvent('edited'), { env: rotating, signWith: 'new-key' });
    await expect(current.response.json()).resolves.toEqual({ status: 'ignored', reason: 'no-notification' });

    const done = { WEBHOOK_SECRET: 'new-key', WEBHOOK_SECRET_PREVIOUS: '' };
    expect((await deliver(issuesEvent('closed'), { env: done })).response.status).toBe(401);
    expect(
      (await deliver(issuesEvent('closed'), { env: { WEBHOOK_SECRET: 'new-key' } })).response.status,
    ).toBe(401);
  });
});

describe('POST /hooks/github — signature (threat model row 2)', () => {
  const raw = JSON.stringify(question());

  it.each([
    ['missing', null],
    ['sha1', 'sha1=0123456789abcdef0123456789abcdef01234567'],
    ['short hex', 'sha256=deadbeef'],
    ['wrong secret', 'computed'],
  ])('answers 401 without detail and writes nothing for a %s signature', async (_name, header) => {
    const signature = header === 'computed' ? await signatureOf(raw, 'someone-else') : header;
    const { response } = await deliver(raw, { signature });

    expect(response.status).toBe(401);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ type: `${PROBLEM_TYPE_PREFIX}webhook-signature`, status: 401 });
    expect(body).not.toHaveProperty('detail');
    expect(await deliveryCount()).toBe(0);
    expect(await cacheEpochOf('storify')).toBe(0);
  });

  it('answers 401 for the right signature in upper-case hex', async () => {
    const signature = await signatureOf(raw, TEST_WEBHOOK_SECRET);
    const upper = `sha256=${signature.slice(7).toUpperCase()}`;
    expect((await deliver(raw, { signature: upper })).response.status).toBe(401);
  });

  it('answers 401 for a valid signature over a re-serialised body', async () => {
    const signature = await signatureOf(raw, TEST_WEBHOOK_SECRET);
    const reserialised = JSON.stringify(JSON.parse(raw) as unknown, null, 1);
    expect((await deliver(reserialised, { signature })).response.status).toBe(401);
  });

  it('answers ping with pong only after the signature checks out', async () => {
    const signed = await deliver(pingEvent(), { event: 'ping' });
    expect(signed.response.status).toBe(200);
    await expect(signed.response.json()).resolves.toEqual({ status: 'pong' });

    expect((await deliver(pingEvent(), { event: 'ping', signature: null })).response.status).toBe(401);
    expect(await deliveryCount()).toBe(0);
  });
});

describe('POST /hooks/github — size and method (threat model row 7)', () => {
  it('answers 413 to 1 MB + 1 byte sent without Content-Length, before the signature is checked', async () => {
    const oversized = new Uint8Array(WEBHOOK_BODY_MAX_BYTES + 1).fill(0x20);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < oversized.length; offset += 64 * 1024) {
          controller.enqueue(oversized.subarray(offset, offset + 64 * 1024));
        }
        controller.close();
      },
    });
    const request = new Request('http://hooks.test/hooks/github', {
      method: 'POST',
      body: stream,
      headers: {
        'x-github-event': 'issues',
        'x-github-delivery': nextDeliveryId(),
        'x-hub-signature-256': 'nonsense',
      },
    });
    expect(request.headers.get('content-length')).toBeNull();
    const ctx = createExecutionContext();
    const response = await createHooksApp({ logSink: () => undefined }).fetch(
      request,
      { ...env, WEBHOOK_SECRET: TEST_WEBHOOK_SECRET },
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(413);
    expect(await deliveryCount()).toBe(0);
  });

  it('answers 413 to a declared Content-Length over 1 MB', async () => {
    const { response } = await deliver(question(), {
      headers: { 'content-length': String(WEBHOOK_BODY_MAX_BYTES + 1) },
    });
    expect(response.status).toBe(413);
  });

  it.each(['GET', 'PUT', 'DELETE'])('answers 405 to %s with Allow: POST', async (method) => {
    const { response } = await deliver(question(), { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});

describe('POST /hooks/github — replays (threat model row 3)', () => {
  it('answers duplicate for the same delivery id and keeps one row', async () => {
    const deliveryId = nextDeliveryId();
    expect((await deliver(question(), { deliveryId })).response.status).toBe(202);
    const replay = await deliver(issuesEvent('closed'), { deliveryId });

    expect(replay.response.status).toBe(200);
    await expect(replay.response.json()).resolves.toEqual({ status: 'duplicate' });
    expect(await deliveryCount()).toBe(1);
    expect(await cacheEpochOf('storify')).toBe(1);
  });

  it('answers duplicate for the same body under a new delivery id (the id is not signed)', async () => {
    const raw = JSON.stringify(question());
    const sender = new RecordingPushSender();
    expect((await deliver(raw, { pushSender: sender })).response.status).toBe(202);
    const replay = await deliver(raw, { pushSender: sender });

    await expect(replay.response.json()).resolves.toEqual({ status: 'duplicate' });
    expect(sender.inLanguage('ru')).toHaveLength(1);
    expect(sender.messages).toHaveLength(PUSH_LANGUAGES.length);
    expect(await cacheEpochOf('storify')).toBe(1);
  });

  it('prunes deliveries older than 7 days on every 100th delivery', async () => {
    await env.DB.prepare(
      `INSERT INTO webhook_deliveries (rowid, delivery_id, event, repo, body_sha256, received_at)
       VALUES (99, 'old', 'issues', 'geeera/storify', 'old-hash', '2026-09-20T00:00:00.000Z')`,
    ).run();
    const now = () => new Date('2026-10-01T12:00:00.000Z');

    const { logs } = await deliver(question(), { now });

    const { results } = await env.DB.prepare('SELECT delivery_id FROM webhook_deliveries').all<{
      delivery_id: string;
    }>();
    expect(results.map((row) => row.delivery_id)).not.toContain('old');
    expect(results).toHaveLength(1);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook deliveries pruned', removed: 1 }),
    );
  });
});

describe('POST /hooks/github — routing (ADR 0003 decision 5, threat model row 8)', () => {
  it('matches repository.full_name case-insensitively', async () => {
    const { response } = await deliver(issuesEvent('closed', { repo: 'Geeera/Storify' }));
    expect(response.status).toBe(200);
    expect(await cacheEpochOf('storify')).toBe(1);
  });

  it.each([
    [
      'an unregistered repository',
      () => issuesEvent('opened', { repo: 'geeera/unknown', labels: ['kind:question'] }),
      'unregistered',
    ],
    [
      'an installation mismatch',
      () => issuesEvent('opened', { installationId: 999, labels: ['kind:question'] }),
      'installation-mismatch',
    ],
  ])('ignores %s with 200 and no epoch bump', async (_name, payload, reason) => {
    const sender = new RecordingPushSender();
    const { response } = await deliver(payload(), { pushSender: sender });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason });
    expect(await cacheEpochOf('storify')).toBe(0);
    expect(sender.messages).toEqual([]);
  });

  // ADR 0008 decision 2 (#466): a delivery is routed by the repository id, never by `full_name`, and reaches a
  // project only when its installation is linked to the project's account.
  describe('the account invariant (threat model C9)', () => {
    it('follows a renamed repository by its id and ignores a reused name with another id', async () => {
      const renamed = await deliver(
        issuesEvent('closed', { repo: 'geeera/storify-renamed', repoId: repoIdOf('geeera/storify') }),
      );
      expect(renamed.response.status).toBe(200);
      expect(await cacheEpochOf('storify')).toBe(1);

      const reusedName = await deliver(issuesEvent('closed', { repo: 'geeera/storify', repoId: 123456 }));
      await expect(reusedName.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'unregistered',
      });
      expect(await cacheEpochOf('storify')).toBe(1);
    });

    it('never lands on another account’s project through its installation', async () => {
      const other = await seedAccount();
      // Account B registered a project on installation 999, which B linked; a delivery for A's repository through
      // B's installation, and a delivery for B's repository through A's installation, both stop.
      await seedProject('theirs', 'other/theirs', { installationId: 999, accountId: other });
      const viaTheirs = await deliver(issuesEvent('closed', { repo: 'geeera/storify', installationId: 999 }));
      await expect(viaTheirs.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      const viaOurs = await deliver(issuesEvent('closed', { repo: 'other/theirs' }));
      await expect(viaOurs.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      expect(await cacheEpochOf('storify')).toBe(0);
      expect(await cacheEpochOf('theirs')).toBe(0);
    });

    it('refuses a project whose installation is linked to another account, or to none', async () => {
      const other = await seedAccount();
      await seedProject('crossed', 'other/crossed', { installationId: 4242, accountId: other, link: false });
      await linkInstallation(4242);
      const crossed = await deliver(issuesEvent('closed', { repo: 'other/crossed', installationId: 4242 }));
      await expect(crossed.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      expect(crossed.logs).toContainEqual(
        expect.objectContaining({ reason: 'installation-account-mismatch', slug: 'crossed' }),
      );

      await seedProject('unlinked', 'other/unlinked', { installationId: 4343, link: false });
      const unlinked = await deliver(issuesEvent('closed', { repo: 'other/unlinked', installationId: 4343 }));
      await expect(unlinked.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      expect(await cacheEpochOf('crossed')).toBe(0);
      expect(await cacheEpochOf('unlinked')).toBe(0);
    });

    // #484: the name-match path is gone. A row registered before 0018 without a backfilled id receives nothing until
    // the owner's backfill (docs/runbooks/repo-id-backfill.md) records its id; the delivery never records it.
    it('fails closed for a row without a repository id: no name match, no backfill, a slug-free warning', async () => {
      await seedProject('legacy-id', 'geeera/legacy-id', { repoId: null });

      const refused = await deliver(issuesEvent('closed', { repo: 'geeera/legacy-id' }));
      expect(refused.response.status).toBe(200);
      await expect(refused.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
      expect(refused.logs).toContainEqual(
        expect.objectContaining({ level: 'warn', reason: 'repo-id-missing' }),
      );
      const warning = refused.logs.find((line) => line['reason'] === 'repo-id-missing');
      expect(warning).not.toHaveProperty('slug');
      const row = await env.DB.prepare('SELECT repo_id, cache_epoch FROM projects WHERE slug = ?1')
        .bind('legacy-id')
        .first<{ repo_id: number | null; cache_epoch: number }>();
      expect(row).toEqual({ repo_id: null, cache_epoch: 0 });

      // Once the owner's backfill has recorded the id, the same delivery is routed by it.
      await env.DB.prepare('UPDATE projects SET repo_id = ?2 WHERE slug = ?1')
        .bind('legacy-id', repoIdOf('geeera/legacy-id'))
        .run();
      const accepted = await deliver(issuesEvent('edited', { repo: 'geeera/legacy-id' }));
      expect(accepted.response.status).toBe(200);
      expect(accepted.logs).not.toContainEqual(expect.objectContaining({ reason: 'repo-id-missing' }));
      expect(await cacheEpochOf('legacy-id')).toBe(1);
    });

    it('logs no repo-id-missing warning for an unregistered repository once every row has an id', async () => {
      const unknown = await deliver(issuesEvent('closed', { repo: 'geeera/unknown' }));
      await expect(unknown.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
      expect(unknown.logs).not.toContainEqual(expect.objectContaining({ reason: 'repo-id-missing' }));
    });

    it('installation events never match a row without a repository id by its name', async () => {
      await seedProject('legacy-access', 'geeera/legacy-access', { repoId: null });
      const removed = await deliver(installationRepositoriesEvent('removed', ['geeera/legacy-access']), {
        event: 'installation_repositories',
      });
      await expect(removed.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
      expect(await accessLostAt('legacy-access')).toBeNull();

      await env.DB.prepare(
        "UPDATE projects SET access_lost_at = '2026-10-02T08:00:00Z' WHERE slug = 'legacy-access'",
      ).run();
      const added = await deliver(installationRepositoriesEvent('added', ['geeera/legacy-access']), {
        event: 'installation_repositories',
      });
      await expect(added.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
      expect(await accessLostAt('legacy-access')).toBe('2026-10-02T08:00:00Z');
    });

    // #463 security re-review: `pull_requests` rows are written only behind the same invariant, by repository id.
    it('writes no pull_requests row for another account’s delivery, or for a row without a repository id', async () => {
      const other = await seedAccount();
      await seedProject('theirs', 'other/theirs', { installationId: 999, accountId: other });
      const count = async (): Promise<number> =>
        (await env.DB.prepare('SELECT count(*) AS n FROM pull_requests').first<{ n: number }>())?.n ?? -1;

      // B's installation delivering A's repository: refused before the sync.
      const crossed = await deliver(
        pullRequestEvent('opened', { number: 5, repoId: repoIdOf('geeera/storify') }),
        { event: 'pull_request' },
      );
      expect(crossed.response.status).toBe(202);
      const viaTheirs = await deliver(
        {
          ...pullRequestEvent('opened', { number: 6, repoId: repoIdOf('geeera/storify') }),
          installation: { id: 999 },
        },
        { event: 'pull_request' },
      );
      await expect(viaTheirs.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      expect(await count()).toBe(1);
      const rows = await env.DB.prepare('SELECT project_slug, number FROM pull_requests').all();
      expect(rows.results).toEqual([{ project_slug: 'storify', number: 5 }]);

      // A pre-0018 row without a backfilled id is refused before the sync (#484): nothing is written for it.
      await seedProject('legacy-pr', 'geeera/legacy-pr', { repoId: null });
      const legacy = await deliver(pullRequestEvent('opened', { number: 7, repo: 'geeera/legacy-pr' }), {
        event: 'pull_request',
      });
      await expect(legacy.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
      expect(await count()).toBe(1);
    });

    it('installation events touch the linked account’s projects only', async () => {
      const other = await seedAccount();
      await seedProject('theirs', 'other/theirs', { installationId: 999, accountId: other });
      // Our installation says it lost B's repository: B's row is untouched.
      await deliver(installationRepositoriesEvent('removed', ['other/theirs']), {
        event: 'installation_repositories',
      });
      expect(await accessLostAt('theirs')).toBeNull();
      // An installation nobody linked reaches nothing.
      const unlinked = await deliver(installationEvent('deleted', 5555), { event: 'installation' });
      await expect(unlinked.response.json()).resolves.toEqual({
        status: 'ignored',
        reason: 'installation-mismatch',
      });
      expect(await accessLostAt('storify')).toBeNull();
    });
  });

  it('ignores an archived project and one without a stored installation', async () => {
    await seedProject('gone', 'geeera/gone', { archivedAt: '2026-10-01T01:00:00Z' });
    await seedProject('legacy', 'geeera/legacy', { installationId: null });

    const archived = await deliver(issuesEvent('closed', { repo: 'geeera/gone' }));
    await expect(archived.response.json()).resolves.toEqual({ status: 'ignored', reason: 'unregistered' });
    const legacy = await deliver(issuesEvent('closed', { repo: 'geeera/legacy' }));
    await expect(legacy.response.json()).resolves.toEqual({
      status: 'ignored',
      reason: 'installation-mismatch',
    });
    expect(await cacheEpochOf('gone')).toBe(0);
    expect(await cacheEpochOf('legacy')).toBe(0);
  });

  it('ignores an unknown event with 200 and writes nothing', async () => {
    const { response } = await deliver({ action: 'created' }, { event: 'star' });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'unhandled-event' });
    expect(await deliveryCount()).toBe(0);
  });

  it('answers 400 to a signed body that is not a JSON object', async () => {
    expect((await deliver('[1,2]')).response.status).toBe(400);
    expect((await deliver('not json')).response.status).toBe(400);
    expect(await deliveryCount()).toBe(0);
  });
});

describe('POST /hooks/github — cache epoch', () => {
  it.each([
    ['issues', issuesEvent('edited')],
    ['issue_comment', issueCommentEvent({ body: 'ok' })],
    ['pull_request', pullRequestEvent('closed')],
    ['workflow_run', workflowRunEvent({ conclusion: 'success' })],
    ['release', releaseEvent()],
    ['push', pushEvent('refs/heads/main')],
  ])('bumps the epoch for %s', async (event, payload) => {
    expect((await deliver(payload, { event })).response.status).toBeLessThan(300);
    expect(await cacheEpochOf('storify')).toBe(1);
  });

  it('does not bump it for a push to another branch', async () => {
    const { response } = await deliver(pushEvent('refs/heads/dev'), { event: 'push' });
    expect(response.status).toBe(200);
    expect(await cacheEpochOf('storify')).toBe(0);
  });
});

describe('POST /hooks/github — own writes and pushes', () => {
  it('drops a comment the console wrote: no push, still a fresh epoch', async () => {
    await env.DB.prepare(
      `INSERT INTO own_writes (comment_id, repo, issue_number, kind, body_hash, url, created_at)
       VALUES (5550001, 'geeera/storify', 42, 'answer', NULL, 'https://github.com/geeera/storify/issues/42#c', '2026-10-01T00:00:00Z')`,
    ).run();
    const sender = new RecordingPushSender();
    const payload = issueCommentEvent({ commentId: 5550001, body: '<!-- pt-chat:pm -->' });

    const { response } = await deliver(payload, { event: 'issue_comment', pushSender: sender });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'own-write' });
    expect(sender.messages).toEqual([]);
    expect(await cacheEpochOf('storify')).toBe(1);
  });

  it('drops a snoozed project’s push (#221) but still bumps the epoch; urgent ones pass by default', async () => {
    await env.DB.prepare(
      "UPDATE projects SET snoozed_at = '2026-10-01T00:00:00.000Z', snoozed_until = NULL WHERE slug = 'storify'",
    ).run();
    const sender = new RecordingPushSender();
    const quiet = await deliver(question(), { pushSender: sender });
    expect(quiet.response.status).toBe(200);
    await expect(quiet.response.json()).resolves.toEqual({ status: 'ignored', reason: 'snoozed' });
    expect(sender.messages).toEqual([]);
    expect(await cacheEpochOf('storify')).toBe(1);

    const release = await deliver(pullRequestEvent('opened', { number: 77 }), {
      event: 'pull_request',
      pushSender: sender,
    });
    expect(release.response.status).toBe(202);
    expect(sender.inLanguage('ru').map(linkOf)).toEqual(['/p/storify/demo']);
  });

  it('mutes urgent ones too when the owner said so, and an expired snooze mutes nothing', async () => {
    const sender = new RecordingPushSender();
    const now = () => new Date('2026-10-05T12:00:00.000Z');
    await env.DB.prepare(
      "UPDATE projects SET snoozed_at = '2026-10-05T11:00:00.000Z', snoozed_until = '2026-10-05T13:00:00.000Z', snooze_allows_urgent = 0 WHERE slug = 'storify'",
    ).run();
    const muted = await deliver(pullRequestEvent('opened'), {
      event: 'pull_request',
      pushSender: sender,
      now,
    });
    await expect(muted.response.json()).resolves.toEqual({ status: 'ignored', reason: 'snoozed' });

    const later = () => new Date('2026-10-05T13:00:00.000Z');
    const back = await deliver(question(), { pushSender: sender, now: later });
    expect(back.response.status).toBe(202);
    expect(sender.inLanguage('ru').map(linkOf)).toEqual(['/p/storify/questions#42']);
  });

  it('queues a mapped push with 202 and the deep link', async () => {
    const sender = new RecordingPushSender();
    const { response, logs } = await deliver(question(), { pushSender: sender });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: 'queued' });
    expect(sender.inLanguage('ru').map(linkOf)).toEqual(['/p/storify/questions#42']);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook fan-out', sent: PUSH_LANGUAGES.length, pruned: 0 }),
    );
  });

  it('delivers the team’s option card with the «Как рекомендовано» button, only navigating (#1323)', async () => {
    const service = new FakePushService();
    const endpoint = await subscribeFakeDevice(service);
    const body = [
      '## Questions for the owner',
      '',
      '**Q1. Which storage do we use?**',
      '- (a) Cloudflare R2 (recommended)',
      '- (b) Self-hosted SeaweedFS',
    ].join('\n');

    const { response } = await deliver(issuesEvent('opened', { labels: ['needs:owner'], body }), {
      pushFetch: service.fetch,
    });

    expect(response.status).toBe(202);
    const [delivery] = service.deliveriesTo(endpoint);
    expect(delivery).toMatchObject({ outcome: 'ok', decryptError: null });
    expect(delivery?.payload).toEqual({
      notification: {
        title: '[Dev] Storify · нужно ваше решение',
        body: '#42 Pick the onboarding copy',
        tag: 'p/storify/questions/42',
        icon: '/icons/dev/icon-192.png',
        lang: 'ru',
        actions: [{ action: 'recommended', title: 'Как рекомендовано' }],
        data: {
          onActionClick: {
            default: { operation: 'navigateLastFocusedOrOpen', url: '/p/storify/questions#42' },
            recommended: {
              operation: 'navigateLastFocusedOrOpen',
              url: '/p/storify/questions/recommended#42',
            },
          },
        },
      },
    });
  });

  it('delivers a trusted question to the owner’s device through web push (fake push service)', async () => {
    const service = new FakePushService();
    const endpoint = await subscribeFakeDevice(service);
    const deliveryId = nextDeliveryId();

    const { response, logs, rawLogs } = await deliver(question(), { pushFetch: service.fetch, deliveryId });

    expect(response.status).toBe(202);
    const [delivery] = service.deliveriesTo(endpoint);
    expect(delivery).toMatchObject({ outcome: 'ok', decryptError: null });
    expect(delivery?.payload).toMatchObject({
      notification: {
        // The hooks specs run as env dev (#237): its pushes carry the prefix and the dev icon.
        title: '[Dev] Storify · нужно ваше решение',
        icon: '/icons/dev/icon-192.png',
        body: '#42 Pick the onboarding copy',
        lang: 'ru',
        data: {
          onActionClick: {
            default: { operation: 'navigateLastFocusedOrOpen', url: '/p/storify/questions#42' },
          },
        },
      },
    });
    expect(delivery?.vapid?.claims).toMatchObject({ sub: 'https://github.com/geeera/team-console' });
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook fan-out', sent: 1, pruned: 0, failed: 0, deliveryId }),
    );
    const vapid = await testVapidBindings();
    expect(rawLogs.join('\n')).not.toContain(vapid.VAPID_PRIVATE_KEY);
    expect(rawLogs.join('\n')).not.toContain(endpoint);
  });

  it('still answers 202 when VAPID is not configured, logging the setting names only', async () => {
    const service = new FakePushService();
    const endpoint = await subscribeFakeDevice(service);

    const { response, logs } = await deliver(question(), {
      pushFetch: service.fetch,
      env: { VAPID_PRIVATE_KEY: undefined },
    });

    expect(response.status).toBe(202);
    expect(service.deliveriesTo(endpoint)).toEqual([]);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'push misconfigured', invalid: ['privateKey'] }),
    );
    // No device was attempted, so none failed (#1209: `failed` counts devices).
    expect(logs).toContainEqual(expect.objectContaining({ message: 'webhook fan-out', sent: 0, failed: 0 }));
  });

  it('sends each event in the language its device stored: one copy per language, none to another language’s device (#782)', async () => {
    const service = new FakePushService();
    const devices = await Promise.all(
      PUSH_LANGUAGES.map(async (language) => ({
        language,
        endpoint: await subscribeFakeDevice(service, language),
      })),
    );

    const { response, logs } = await deliver(question(), { pushFetch: service.fetch });

    expect(response.status).toBe(202);
    for (const { language, endpoint } of devices) {
      const received = service
        .deliveriesTo(endpoint)
        .map(
          (delivery) => (delivery.payload as { notification: { title: string; lang: string } }).notification,
        );
      // The hooks specs run as env dev (#237): its pushes carry the prefix.
      expect(received.map((notification) => notification.title)).toEqual([
        `[Dev] ${PUSH_COPY[language].decisionTitle('Storify')}`,
      ]);
      expect(received.map((notification) => notification.lang)).toEqual([language]);
    }
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook fan-out', sent: PUSH_LANGUAGES.length, failed: 0 }),
    );
  });

  it('sends nothing on an unknown ENVIRONMENT rather than an unmarked push (#237)', async () => {
    const service = new FakePushService();
    const endpoint = await subscribeFakeDevice(service);

    const { response, logs } = await deliver(question(), {
      pushFetch: service.fetch,
      env: { ENVIRONMENT: 'prod' },
    });

    expect(response.status).toBe(202);
    expect(service.deliveriesTo(endpoint)).toEqual([]);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'push misconfigured', invalid: ['ENVIRONMENT'] }),
    );
  });

  it('ignores an outsider’s marker comment with untrusted-author', async () => {
    const sender = new RecordingPushSender();
    const payload = issueCommentEvent({ body: '<!-- pt-chat:pm -->', commentAssociation: 'NONE' });
    const { response } = await deliver(payload, { event: 'issue_comment', pushSender: sender });
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'untrusted-author' });
    expect(sender.messages).toEqual([]);
  });

  it('still answers 202 when the fan-out throws, and logs the error by name with the deliveryId (row 10)', async () => {
    const deliveryId = nextDeliveryId();
    const sender = new RecordingPushSender(new TypeError('push service down'));
    const { response, logs, rawLogs } = await deliver(question(), { pushSender: sender, deliveryId });

    expect(response.status).toBe(202);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'push fan-out failed', error: 'TypeError', deliveryId }),
    );
    expect(rawLogs.join('\n')).not.toContain('push service down');
  });

  it('counts failed devices, not per-language copies (#1209)', async () => {
    const service = new FakePushService();
    const endpoints = [await subscribeFakeDevice(service, 'ru'), await subscribeFakeDevice(service, 'en')];
    for (const endpoint of endpoints) {
      service.next(endpoint, 'unavailable');
    }

    const { logs } = await deliver(question(), { pushFetch: service.fetch });

    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook fan-out', sent: 0, failed: endpoints.length }),
    );
  });

  it('frees the dedupe row when processing fails, so GitHub’s redelivery is processed', async () => {
    const deliveryId = nextDeliveryId();
    await env.DB.prepare('ALTER TABLE projects RENAME COLUMN cache_epoch TO cache_epoch_x').run();
    try {
      const failed = await deliver(issuesEvent('closed'), { deliveryId });
      expect(failed.response.status).toBe(500);
      expect(await deliveryCount()).toBe(0);
    } finally {
      await env.DB.prepare('ALTER TABLE projects RENAME COLUMN cache_epoch_x TO cache_epoch').run();
    }
    expect((await deliver(issuesEvent('closed'), { deliveryId })).response.status).toBe(200);
  });
});

interface PullRequestRowView {
  readonly state: string;
  readonly title: string;
  readonly head_sha: string;
  readonly url: string;
  readonly ci_state: string;
  readonly ci_stale: number;
  readonly updated_at: string;
}

async function pullRow(slug: string, number: number): Promise<PullRequestRowView | null> {
  return env.DB.prepare(
    'SELECT state, title, head_sha, url, ci_state, ci_stale, updated_at FROM pull_requests WHERE project_slug = ?1 AND number = ?2',
  )
    .bind(slug, number)
    .first<PullRequestRowView>();
}

async function pullCount(): Promise<number> {
  return (await env.DB.prepare('SELECT count(*) AS n FROM pull_requests').first<{ n: number }>())?.n ?? -1;
}

describe('POST /hooks/github — pull_requests sync (#463)', () => {
  const NEXT_HEAD = 'f'.repeat(40);

  it('writes the row of an opened pull request, its URL built here, its CI unknown until read', async () => {
    const { response } = await deliver(pullRequestEvent('opened', { number: 12, base: 'dev' }), {
      event: 'pull_request',
    });
    expect(response.status).toBeLessThan(300);
    await expect(pullRow('storify', 12)).resolves.toEqual({
      state: 'open',
      title: 'Release 0.4.0',
      head_sha: PULL_HEAD_SHA,
      url: 'https://github.com/geeera/storify/pull/12',
      ci_state: 'unknown',
      ci_stale: 1,
      updated_at: '2026-10-06T12:00:00.000Z',
    });
  });

  it('follows a new head and a merge, and drops a delivery older than the row', async () => {
    await deliver(pullRequestEvent('opened', { number: 12 }), { event: 'pull_request' });
    await env.DB.prepare("UPDATE pull_requests SET ci_state = 'success', ci_stale = 0").run();
    await deliver(
      pullRequestEvent('synchronize', { number: 12, headSha: NEXT_HEAD, updatedAt: '2026-10-06T13:00:00Z' }),
      { event: 'pull_request' },
    );
    expect(await pullRow('storify', 12)).toMatchObject({
      head_sha: NEXT_HEAD,
      ci_state: 'unknown',
      ci_stale: 1,
    });

    await deliver(
      pullRequestEvent('edited', { number: 12, title: 'Older title', updatedAt: '2026-10-06T12:30:00Z' }),
      { event: 'pull_request' },
    );
    expect(await pullRow('storify', 12)).toMatchObject({ title: 'Release 0.4.0', head_sha: NEXT_HEAD });

    await deliver(
      pullRequestEvent('closed', {
        number: 12,
        headSha: NEXT_HEAD,
        updatedAt: '2026-10-06T14:00:00Z',
        mergedAt: '2026-10-06T14:00:00Z',
      }),
      { event: 'pull_request' },
    );
    expect(await pullRow('storify', 12)).toMatchObject({ state: 'merged' });
  });

  // #783 S1: analytics reads lead time and throughput from these, so a merge once seen stays.
  it('writes the opened and merged times, and keeps the merge through a later delivery', async () => {
    const times = async () =>
      env.DB.prepare('SELECT opened_at, merged_at FROM pull_requests WHERE project_slug = ?1 AND number = ?2')
        .bind('storify', 14)
        .first<{ opened_at: string | null; merged_at: string | null }>();
    await deliver(pullRequestEvent('opened', { number: 14 }), { event: 'pull_request' });
    await expect(times()).resolves.toEqual({ opened_at: '2026-10-06T11:00:00.000Z', merged_at: null });
    await deliver(
      pullRequestEvent('closed', {
        number: 14,
        updatedAt: '2026-10-06T14:00:00Z',
        mergedAt: '2026-10-06T13:59:58Z',
      }),
      { event: 'pull_request' },
    );
    await expect(times()).resolves.toEqual({
      opened_at: '2026-10-06T11:00:00.000Z',
      merged_at: '2026-10-06T13:59:58.000Z',
    });
    await deliver(pullRequestEvent('edited', { number: 14, updatedAt: '2026-10-06T15:00:00Z' }), {
      event: 'pull_request',
    });
    await expect(times()).resolves.toMatchObject({ merged_at: '2026-10-06T13:59:58.000Z' });
  });

  it('records whether the head lives in a fork: another repository or a deleted one (#1103)', async () => {
    const forkOf = async (number: number): Promise<number | null | undefined> =>
      (
        await env.DB.prepare('SELECT head_fork FROM pull_requests WHERE project_slug = ?1 AND number = ?2')
          .bind('storify', number)
          .first<{ head_fork: number | null }>()
      )?.head_fork;
    await deliver(pullRequestEvent('opened', { number: 21 }), { event: 'pull_request' });
    await deliver(pullRequestEvent('opened', { number: 22, headRepo: 'someone/storify' }), {
      event: 'pull_request',
    });
    await deliver(pullRequestEvent('opened', { number: 23, headRepo: null }), { event: 'pull_request' });
    await deliver(pullRequestEvent('opened', { number: 24, headRepo: 'GEEERA/Storify' }), {
      event: 'pull_request',
    });
    expect([await forkOf(21), await forkOf(22), await forkOf(23), await forkOf(24)]).toEqual([0, 1, 1, 0]);
  });

  it('marks the CI of a head stale when a workflow run on it completes', async () => {
    await deliver(pullRequestEvent('opened', { number: 12 }), { event: 'pull_request' });
    await env.DB.prepare("UPDATE pull_requests SET ci_state = 'pending', ci_stale = 0").run();
    await deliver(workflowRunEvent({ headSha: NEXT_HEAD }), { event: 'workflow_run' });
    expect(await pullRow('storify', 12)).toMatchObject({ ci_state: 'pending', ci_stale: 0 });
    await deliver(workflowRunEvent({ headSha: PULL_HEAD_SHA }), { event: 'workflow_run' });
    expect(await pullRow('storify', 12)).toMatchObject({ ci_state: 'pending', ci_stale: 1 });
  });

  it('writes nothing when the delivery’s repository id is not the project’s (a rename or a transfer)', async () => {
    await resetDatabase();
    await seedProject('storify', 'geeera/storify', { repoId: 860001 });
    await deliver(pullRequestEvent('opened', { number: 12, repoId: 990001 }), { event: 'pull_request' });
    expect(await pullCount()).toBe(0);
    await deliver(pullRequestEvent('opened', { number: 12, repoId: 860001 }), { event: 'pull_request' });
    expect(await pullCount()).toBe(1);
  });

  it('writes nothing for an unregistered repository, another installation, a label change or a bad payload', async () => {
    await deliver(pullRequestEvent('opened', { repo: 'geeera/elsewhere' }), { event: 'pull_request' });
    await resetDatabase();
    await seedProject('storify', 'geeera/storify', { installationId: 999 });
    await deliver(pullRequestEvent('opened'), { event: 'pull_request' });
    await resetDatabase();
    await seedProject('storify', 'geeera/storify');
    await deliver(pullRequestEvent('labeled'), { event: 'pull_request' });
    const { response } = await deliver(pullRequestEvent('opened', { headSha: 'not-a-sha' }), {
      event: 'pull_request',
    });
    expect(response.status).toBeLessThan(300);
    expect(await pullCount()).toBe(0);
  });
});

describe('POST /hooks/github — push recipients are the project’s account (#1209)', () => {
  it('pushes account A’s event to A’s members only: never B’s, never a device without a user', async () => {
    const service = new FakePushService();
    const accountB = await seedAccount();
    await seedProject('theirs', 'other/theirs', { installationId: 999, accountId: accountB });
    const memberB = await seedMember(accountB, 'member');
    const ownersDevice = await subscribeFakeDevice(service);
    const bDevice = await subscribeFakeDevice(service, 'ru', memberB);
    const userlessDevice = await subscribeFakeDevice(service, 'ru', null);

    const forA = await deliver(question(), { pushFetch: service.fetch });
    expect(forA.response.status).toBe(202);
    expect(service.deliveriesTo(ownersDevice)).toHaveLength(1);
    expect(service.deliveriesTo(bDevice)).toEqual([]);
    expect(service.deliveriesTo(userlessDevice)).toEqual([]);

    // And the other way round: B's event reaches B's member (a `member`, not only an owner) and not A's owner.
    const forB = await deliver(
      issuesEvent('opened', { labels: ['kind:question'], repo: 'other/theirs', installationId: 999 }),
      { pushFetch: service.fetch },
    );
    expect(forB.response.status).toBe(202);
    expect(service.deliveriesTo(bDevice)).toHaveLength(1);
    expect(service.deliveriesTo(ownersDevice)).toHaveLength(1);
    expect(service.deliveriesTo(userlessDevice)).toEqual([]);
    const titles = service
      .deliveriesTo(bDevice)
      .map((delivery) => (delivery.payload as { notification: { title: string } }).notification.title);
    expect(titles.join()).not.toContain('Storify');
  });

  it('sends nothing for a project whose account has no members to resolve (fail closed)', async () => {
    const service = new FakePushService();
    const lonely = await seedAccount();
    await seedProject('lonely', 'other/lonely', { installationId: 4545, accountId: lonely });
    const ownersDevice = await subscribeFakeDevice(service);
    const userlessDevice = await subscribeFakeDevice(service, 'ru', null);

    const { response, logs } = await deliver(
      issuesEvent('opened', { labels: ['kind:question'], repo: 'other/lonely', installationId: 4545 }),
      { pushFetch: service.fetch },
    );

    expect(response.status).toBe(202);
    expect(service.deliveriesTo(ownersDevice)).toEqual([]);
    expect(service.deliveriesTo(userlessDevice)).toEqual([]);
    expect(logs).toContainEqual(
      expect.objectContaining({ message: 'webhook push skipped', reason: 'no-devices', recipients: 0 }),
    );
    expect(logs).toContainEqual(expect.objectContaining({ message: 'webhook fan-out', sent: 0, failed: 0 }));
  });

  it('addresses an installation’s "access lost" push to the installation’s account', async () => {
    const sender = new RecordingPushSender();
    await deliver(installationRepositoriesEvent('removed', ['geeera/storify']), {
      event: 'installation_repositories',
      pushSender: sender,
    });
    expect(sender.accountIds).toEqual([OWNER_ACCOUNT_ID]);
  });
});

describe('POST /hooks/github — installation events', () => {
  it('installation_repositories.removed marks the project and queues "access lost"; added clears it', async () => {
    const sender = new RecordingPushSender();
    const removed = await deliver(installationRepositoriesEvent('removed', ['Geeera/Storify']), {
      event: 'installation_repositories',
      pushSender: sender,
      now: () => new Date('2026-10-02T08:00:00.000Z'),
    });

    expect(removed.response.status).toBe(202);
    expect(await accessLostAt('storify')).toBe('2026-10-02T08:00:00.000Z');
    expect(sender.inLanguage('ru').map(linkOf)).toEqual(['/settings/projects/storify']);
    expect(sender.inLanguage('ru')[0]?.notification.title).toBe(
      'Storify · консоль потеряла доступ к geeera/storify',
    );

    const added = await deliver(installationRepositoriesEvent('added', ['geeera/storify']), {
      event: 'installation_repositories',
    });
    expect(added.response.status).toBe(200);
    await expect(added.response.json()).resolves.toEqual({ status: 'updated' });
    expect(await accessLostAt('storify')).toBeNull();
  });

  it('ignores a removal from another installation or of an unregistered repository', async () => {
    // #466: an installation nobody linked is refused before the repositories are read.
    const other = await deliver(installationRepositoriesEvent('removed', ['geeera/storify'], 999), {
      event: 'installation_repositories',
    });
    await expect(other.response.json()).resolves.toEqual({
      status: 'ignored',
      reason: 'installation-mismatch',
    });
    await deliver(installationRepositoriesEvent('removed', ['geeera/unknown']), {
      event: 'installation_repositories',
    });
    expect(await accessLostAt('storify')).toBeNull();
  });

  it('installation.deleted marks every project of that installation', async () => {
    await seedProject('second', 'geeera/second');
    await seedProject('elsewhere', 'geeera/elsewhere', { installationId: 999 });

    const { response } = await deliver(installationEvent('deleted'), { event: 'installation' });

    expect(response.status).toBe(202);
    expect(await accessLostAt('storify')).not.toBeNull();
    expect(await accessLostAt('second')).not.toBeNull();
    expect(await accessLostAt('elsewhere')).toBeNull();
  });

  it('ignores other installation actions', async () => {
    const { response } = await deliver(installationEvent('created'), { event: 'installation' });
    await expect(response.json()).resolves.toEqual({ status: 'ignored', reason: 'no-notification' });
  });
});

describe('POST /hooks/github — logs (threat model row 9)', () => {
  it('logs a delivery as {deliveryId, event, repo, status} with no payload field and no secret', async () => {
    const deliveryId = nextDeliveryId();
    const payload = issuesEvent('opened', { labels: ['kind:question'], title: 'Sentinel title 7f3a' });
    const { rawLogs, logs } = await deliver(payload, { deliveryId, pushSender: new RecordingPushSender() });

    const line = logs.find((entry) => entry['message'] === 'webhook delivery');
    expect(line).toBeDefined();
    const { level, message, service, requestId, ts, ...fields } = line ?? {};
    expect({ level, message, service, requestId: typeof requestId, ts: typeof ts }).toEqual({
      level: 'info',
      message: 'webhook delivery',
      service: 'hooks',
      requestId: 'string',
      ts: 'string',
    });
    expect(fields).toEqual({ deliveryId, event: 'issues', repo: 'geeera/storify', status: 'queued' });

    const all = rawLogs.join('\n');
    expect(all).not.toContain('Sentinel title 7f3a');
    expect(all).not.toContain(TEST_WEBHOOK_SECRET);
    expect(all).not.toContain('sha256=');
  });

  it('logs a rejected signature without the secret or the header', async () => {
    const { rawLogs } = await deliver(question(), { signature: `sha256=${'0'.repeat(64)}` });
    const all = rawLogs.join('\n');
    expect(all).toContain('rejected:signature');
    expect(all).not.toContain(TEST_WEBHOOK_SECRET);
    expect(all).not.toContain('0'.repeat(64));
  });
});
