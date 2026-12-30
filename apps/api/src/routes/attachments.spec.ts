import { env } from 'cloudflare:test';
import {
  ATTACHMENTS_PER_MESSAGE_MAX,
  ATTACHMENT_ACCOUNT_MAX_BYTES,
  ATTACHMENT_BUFFERED_FILE_MAX_BYTES,
  ATTACHMENT_BUFFERED_JOB_MAX_BYTES,
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_FRAME_MS_MAX,
  ATTACHMENT_JOB_REQUESTS_MAX,
  ATTACHMENT_ONLY_BODY,
  ATTACHMENT_PART_BYTES,
  RUNNER_PROXY_HEADER,
  RUNNER_PROXY_STREAM,
  accountShareOf,
  attachmentEnvironmentLimitsOf,
  isAttachmentLimitsDto,
  isAttachmentListDto,
  isProblemDetails,
  problemSlugOf,
  type AttachmentListDto,
  type CommentDto,
  type ItemDto,
  type OidcExchangeResponse,
} from '@shared/contracts';
import { attachmentObjectKeyOf } from '@worker/db';
import { JOB_ROLES } from '../auth/job-roles';
import type { ApiEnv } from '../env';
import {
  P,
  call,
  claimJobOf,
  clientKeyOf,
  createFile,
  filesOff,
  linkToChat,
  pngOf,
  resetFileCounters,
  seedFileOwner,
  sendParts,
  setUsage,
  textOf,
  uploadFile,
} from '../testing/attachment-kit';
import {
  actionsToken,
  createTestIssuer,
  dispatchedRunOf,
  exchangeBodyOf,
  postExchange,
  runClaimsOf,
  saveAccessSource,
  seedActionsJob,
  type ActionsProject,
} from '../testing/actions-oidc-kit';
import { cancelJobsInFlight, enrolRunner, sendAsJob } from '../testing/runner-kit';
import { seedMembership, seedSession, seedUser, type SessionUser } from '../testing/session-kit';
import { sendAsService } from '../testing/tracker-kit';

// #1555 (ADR 0016, threat model F1–F22, the S1 checks): the attachment routes through the whole app, in workerd with
// Miniflare's R2. Each case seeds a fresh account and console-tracker project, so its limits and counters are its own.

const files = (): R2Bucket => (env as ApiEnv).FILES as R2Bucket;

async function slugOf(response: Response): Promise<string | null> {
  const body: unknown = await response.clone().json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

async function expectProblem(response: Response, status: number, slug: string): Promise<void> {
  expect({ status: response.status, slug: await slugOf(response) }).toEqual({ status, slug });
}

async function newItem(
  owner: SessionUser,
  slug: string,
  body: Record<string, unknown> = {},
): Promise<ItemDto> {
  const response = await call(
    'POST',
    `${P}/${slug}/items`,
    { kind: 'chore', title: 'With files', ...body },
    { as: owner },
  );
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as ItemDto;
}

async function list(
  owner: Pick<SessionUser, 'cookie'>,
  slug: string,
  number: number,
): Promise<AttachmentListDto> {
  const response = await call('GET', `${P}/${slug}/items/${String(number)}/attachments`, undefined, {
    as: owner,
  });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(isAttachmentListDto(body)).toBe(true);
  return body as AttachmentListDto;
}

async function memberOf(owner: SessionUser): Promise<SessionUser> {
  const userId = await seedUser('member');
  await seedMembership(owner.account.id, userId, 'member');
  return { userId, cookie: await seedSession(userId), account: owner.account };
}

async function coOwnerOf(owner: SessionUser): Promise<SessionUser> {
  const userId = await seedUser('co-owner');
  await seedMembership(owner.account.id, userId, 'owner');
  return { userId, cookie: await seedSession(userId), account: owner.account };
}

beforeEach(async () => {
  await resetFileCounters();
  await cancelJobsInFlight();
});

describe('without the FILES binding', () => {
  it('answers limits with enabled: false and every other route 503 attachments-off', async () => {
    const { owner, slug } = await seedFileOwner();
    const off = { as: owner, bindings: filesOff() };
    const limits = await call('GET', `${P}/${slug}/attachments/limits`, undefined, off);
    expect(limits.status).toBe(200);
    expect(await limits.json()).toEqual({ enabled: false });
    const id = '01M6YSNJ0000000000000000AT';
    const routes: [Parameters<typeof call>[0], string, unknown][] = [
      ['POST', `${P}/${slug}/attachments`, { name: 'a.png', sizeBytes: 1, clientKey: clientKeyOf() }],
      ['PUT', `${P}/${slug}/attachments/${id}/parts/1`, new Uint8Array([1])],
      ['POST', `${P}/${slug}/attachments/${id}/complete`, { parts: [] }],
      ['DELETE', `${P}/${slug}/attachments/${id}`, undefined],
      ['GET', `${P}/${slug}/attachments/${id}`, undefined],
      ['GET', `${P}/${slug}/attachments/${id}/content`, undefined],
      ['GET', `${P}/${slug}/items/1/attachments`, undefined],
      ['POST', `${P}/${slug}/items/1/attachments`, { ids: [id] }],
    ];
    for (const [method, path, body] of routes) {
      await expectProblem(await call(method, path, body, off), 503, 'attachments-off');
    }
    await expectProblem(
      await call('POST', `${P}/${slug}/items`, { kind: 'chore', title: 'x', attachments: [id] }, off),
      503,
      'attachments-off',
    );
  });
});

describe('GET …/attachments/limits', () => {
  it('names the limits to the owner and a member, and what the account holds to the owner alone', async () => {
    const { owner, slug } = await seedFileOwner();
    await uploadFile(slug, pngOf(), { as: owner });
    for (const [reader, used] of [
      [owner, { accountUsedBytes: 64 }],
      [await memberOf(owner), {}],
    ] as const) {
      const response = await call('GET', `${P}/${slug}/attachments/limits`, undefined, { as: reader });
      const body: unknown = await response.json();
      expect(isAttachmentLimitsDto(body)).toBe(true);
      // The whole answer: for a member the key itself is absent, never a zero or a null.
      expect(body).toEqual({
        enabled: true,
        fileMaxBytes: ATTACHMENT_FILE_MAX_BYTES,
        filesPerMessageMax: ATTACHMENTS_PER_MESSAGE_MAX,
        partBytes: ATTACHMENT_PART_BYTES,
        accountMaxBytes: ATTACHMENT_ACCOUNT_MAX_BYTES,
        ...used,
      });
    }
  });
});

describe('the upload', () => {
  it('reserves, streams every part and turns ready with the type its bytes prove', async () => {
    const { owner, slug } = await seedFileOwner();
    const bytes = pngOf(4, 4, ATTACHMENT_PART_BYTES + 1000);
    const upload = await createFile(slug, bytes, { as: owner, name: 'Снимок экрана.png' });
    expect(upload).toMatchObject({
      partBytes: ATTACHMENT_PART_BYTES,
      partCount: 2,
      attachment: { state: 'uploading' },
    });
    const parts = await sendParts(slug, upload, bytes, { as: owner });
    const done = await call(
      'POST',
      `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
      { parts },
      { as: owner },
    );
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({
      state: 'ready',
      mediaType: 'image/png',
      kind: 'image',
      name: 'Снимок экрана.png',
    });
    const again = await call(
      'POST',
      `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
      { parts },
      { as: owner },
    );
    expect(again.status, 'a repeated complete answers the ready file').toBe(200);
    const stored = await files().head(attachmentObjectKeyOf(owner.account.id, upload.attachment.id));
    expect(stored?.size).toBe(bytes.byteLength);
  });

  it('answers a repeated client key with the first file, and refuses it for another file', async () => {
    const { owner, slug } = await seedFileOwner();
    const body = { name: 'a.txt', sizeBytes: 10, clientKey: clientKeyOf() };
    const first = await call('POST', `${P}/${slug}/attachments`, body, { as: owner });
    expect(first.status).toBe(201);
    const id = ((await first.json()) as { attachment: { id: string } }).attachment.id;
    const repeat = await call('POST', `${P}/${slug}/attachments`, body, { as: owner });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({ attachment: { id } });
    await expectProblem(
      await call('POST', `${P}/${slug}/attachments`, { ...body, sizeBytes: 11 }, { as: owner }),
      422,
      'attachment-invalid',
    );
    expect((await call('DELETE', `${P}/${slug}/attachments/${id}`, undefined, { as: owner })).status).toBe(
      204,
    );
    await expectProblem(
      await call('POST', `${P}/${slug}/attachments`, body, { as: owner }),
      404,
      'attachment-not-found',
    );
  });

  it('takes a key frame up to a day into its video and refuses one later as invalid, not a 500 (#1577)', async () => {
    const { owner, slug } = await seedFileOwner();
    const mp4 = new Uint8Array(64);
    mp4.set([0, 0, 0, 0x20, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0]);
    const video = await uploadFile(slug, mp4, { as: owner, name: 'clip.mp4' });
    expect(video.kind).toBe('video');
    const frame = (frameMs: number) =>
      call(
        'POST',
        `${P}/${slug}/attachments`,
        { name: 'f.png', sizeBytes: 64, clientKey: clientKeyOf(), parentId: video.id, frameMs },
        { as: owner },
      );
    expect((await frame(ATTACHMENT_FRAME_MS_MAX)).status).toBe(201);
    const late = await frame(ATTACHMENT_FRAME_MS_MAX + 1);
    await expectProblem(late, 422, 'attachment-invalid');
  });

  it.each([
    ['an empty file', { sizeBytes: 0 }, 422, 'attachment-empty'],
    ['a file over 200 MB', { sizeBytes: ATTACHMENT_FILE_MAX_BYTES + 1 }, 422, 'attachment-too-large'],
    ['a name of control characters only', { name: '\u0007\u200b' }, 422, 'attachment-invalid'],
    ['a short client key', { clientKey: 'short' }, 422, 'attachment-invalid'],
    ['a member the contract does not know', { mediaType: 'image/png' }, 422, 'attachment-invalid'],
  ])('refuses %s', async (_label, change, status, type) => {
    const { owner, slug } = await seedFileOwner();
    const response = await call(
      'POST',
      `${P}/${slug}/attachments`,
      { name: 'a.png', sizeBytes: 10, clientKey: clientKeyOf(), ...change },
      { as: owner },
    );
    await expectProblem(response, status, type);
  });

  it('refuses a part of the wrong length, by header and by part number', async () => {
    const { owner, slug } = await seedFileOwner();
    const bytes = pngOf(4, 4, ATTACHMENT_PART_BYTES + 10);
    const upload = await createFile(slug, bytes, { as: owner });
    const path = `${P}/${slug}/attachments/${upload.attachment.id}/parts`;
    await expectProblem(
      await call('PUT', `${path}/1`, bytes.subarray(0, 100), { as: owner }),
      422,
      'attachment-part-length',
    );
    await expectProblem(
      await call('PUT', `${path}/2`, bytes.subarray(0, 11), { as: owner }),
      422,
      'attachment-part-length',
    );
    await expectProblem(
      await call('PUT', `${path}/3`, bytes.subarray(0, 10), { as: owner }),
      422,
      'attachment-part-length',
    );
    // A body longer than its Content-Length never reaches R2 as more bytes.
    const streamed = await call('PUT', `${path}/2`, bytes.subarray(0, 10), {
      as: owner,
      headers: { 'Content-Length': '10' },
    });
    expect(streamed.status).toBe(200);
  });

  it('stops part requests at twice the parts, repeats included', async () => {
    const { owner, slug } = await seedFileOwner();
    const bytes = textOf('0123456789');
    const upload = await createFile(slug, bytes, { as: owner, name: 'a.txt' });
    const path = `${P}/${slug}/attachments/${upload.attachment.id}/parts/1`;
    expect((await call('PUT', path, bytes, { as: owner })).status).toBe(200);
    expect((await call('PUT', path, bytes, { as: owner })).status).toBe(200);
    await expectProblem(await call('PUT', path, bytes, { as: owner }), 409, 'attachment-parts-exhausted');
  });

  it('streams a part into R2 instead of buffering it', async () => {
    const { owner, slug } = await seedFileOwner();
    const seen: unknown[] = [];
    const real = files();
    const spy: R2Bucket = new Proxy(real, {
      get(target, property: string | symbol) {
        if (property === 'resumeMultipartUpload') {
          return (key: string, uploadId: string) => {
            const upload = target.resumeMultipartUpload(key, uploadId);
            return new Proxy(upload, {
              get(inner, name: string | symbol) {
                if (name === 'uploadPart') {
                  return (n: number, value: unknown) => {
                    seen.push(value);
                    return inner.uploadPart(n, value as ReadableStream);
                  };
                }
                const member: unknown = Reflect.get(inner, name);
                return typeof member === 'function'
                  ? (member as (...args: unknown[]) => unknown).bind(inner)
                  : member;
              },
            });
          };
        }
        const member: unknown = Reflect.get(target, property);
        return typeof member === 'function'
          ? (member as (...args: unknown[]) => unknown).bind(target)
          : member;
      },
    });
    const bindings = { ...(env as ApiEnv), FILES: spy };
    await uploadFile(slug, pngOf(), { as: owner, bindings });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(ReadableStream);
  });

  it('finishes on a retry when the type check failed after R2 had put the parts together', async () => {
    const { owner, slug } = await seedFileOwner();
    const bytes = pngOf();
    const upload = await createFile(slug, bytes, { as: owner });
    const parts = await sendParts(slug, upload, bytes, { as: owner });
    const real = files();
    const failing: R2Bucket = new Proxy(real, {
      get(target, property: string | symbol) {
        if (property === 'get') {
          return () => Promise.reject(new Error('R2 is away'));
        }
        const member: unknown = Reflect.get(target, property);
        return typeof member === 'function'
          ? (member as (...args: unknown[]) => unknown).bind(target)
          : member;
      },
    });
    const complete = (bindings?: ApiEnv): Promise<Response> =>
      call(
        'POST',
        `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
        { parts },
        { as: owner, ...(bindings === undefined ? {} : { bindings }) },
      );
    await expectProblem(await complete({ ...(env as ApiEnv), FILES: failing }), 503, 'attachment-storage');
    const retried = await complete();
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ state: 'ready', mediaType: 'image/png' });
  });

  it('lets exactly one of two parallel creates take the last bytes of the account', async () => {
    const { owner, slug } = await seedFileOwner();
    // 1.9 GB stored long ago (outside the hourly limits), 100 MB left.
    for (let index = 0; index < 10; index += 1) {
      await env.DB.prepare(
        `INSERT INTO attachments (id, account_id, project_slug, uploader_user_id, name, size_bytes, media_type, kind,
           state, client_key, created_at, ready_at)
         VALUES (?1, ?2, ?3, ?4, 'old', 190000000, 'image/png', 'image', 'ready', ?5, ?6, ?6)`,
      )
        .bind(
          `01M6YSNJ0000000000000ABCD${String(index)}`,
          owner.account.id,
          slug,
          owner.userId,
          `old-file-key-${String(index)}`,
          '2026-01-01T00:00:00.000Z',
        )
        .run();
    }
    const body = () => ({ name: 'big.bin', sizeBytes: 60_000_000, clientKey: clientKeyOf() });
    const answers = await Promise.all([
      call('POST', `${P}/${slug}/attachments`, body(), { as: owner }),
      call('POST', `${P}/${slug}/attachments`, body(), { as: owner }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    const refused = answers.find((answer) => answer.status === 409);
    expect(await refused?.json()).toMatchObject({
      scope: 'account',
      usedBytes: 1_960_000_000,
      limitBytes: 2_000_000_000,
    });
  });
});

describe('the content type (F4, F5, F13)', () => {
  async function headersOf(bytes: Uint8Array, name: string): Promise<Headers> {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, bytes, { as: owner, name });
    const response = await call('GET', `${P}/${slug}/attachments/${file.id}/content`, undefined, {
      as: owner,
    });
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    return response.headers;
  }

  const ALWAYS = {
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'accept-ranges': 'bytes',
  };

  it('serves an image inline as itself, for five minutes in the reader’s own cache', async () => {
    const headers = await headersOf(pngOf(), 'Экран "1"; x.png');
    expect(Object.fromEntries(headers)).toMatchObject({
      ...ALWAYS,
      'content-type': 'image/png',
      'cache-control': 'private, max-age=300',
      'content-disposition': `inline; filename="file"; filename*=UTF-8''%D0%AD%D0%BA%D1%80%D0%B0%D0%BD%20%221%22%3B%20x.png`,
    });
  });

  it.each([
    ['HTML named as a picture', '<!doctype html><script>alert(1)</script>', 'x.png'],
    ['SVG', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'x.svg'],
    ['XML', '<?xml version="1.0"?><a/>', 'x.xml'],
  ])('serves %s as a download that never runs', async (_label, text, name) => {
    const headers = await headersOf(textOf(text), name);
    expect(Object.fromEntries(headers)).toMatchObject({
      ...ALWAYS,
      'content-type': 'application/octet-stream',
      'cache-control': 'private, no-store',
    });
    expect(headers.get('content-disposition')).toMatch(/^attachment; filename="file"; filename\*=UTF-8''/);
  });

  it('serves a GIF that is also HTML as an image, never as HTML', async () => {
    const polyglot = textOf('GIF89a\u0004\u0000\u0004\u0000<html><script>alert(1)</script>');
    const headers = await headersOf(polyglot, 'x.html');
    expect(headers.get('content-type')).toBe('image/gif');
    expect(headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
  });

  it('serves an image over 50 megapixels as a download', async () => {
    const headers = await headersOf(pngOf(10_000, 5_001), 'huge.png');
    expect(headers.get('content-type')).toBe('application/octet-stream');
  });

  it('serves plain text as a download too: only the inline types are named', async () => {
    const headers = await headersOf(textOf('a log line\n'), 'log.txt');
    expect(headers.get('content-type')).toBe('application/octet-stream');
  });
});

describe('Range (F12)', () => {
  it.each([
    ['bytes=0-3', 206, 'bytes 0-3/10', '0123'],
    ['bytes=6-', 206, 'bytes 6-9/10', '6789'],
    ['bytes=-3', 206, 'bytes 7-9/10', '789'],
    ['bytes=8-100', 206, 'bytes 8-9/10', '89'],
    ['bytes=-100', 206, 'bytes 0-9/10', '0123456789'],
  ])('answers %s', async (range, status, contentRange, text) => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, textOf('0123456789'), { as: owner, name: 'n.txt' });
    const response = await call('GET', `${P}/${slug}/attachments/${file.id}/content`, undefined, {
      as: owner,
      headers: { Range: range },
    });
    expect(response.status).toBe(status);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(response.headers.get('content-length')).toBe(String(text.length));
    expect(await response.text()).toBe(text);
  });

  it.each(['bytes=0-1,4-5', 'bytes=10-', 'bytes=5-2', 'bytes=-0', 'items=0-1', 'bytes=x-1', 'bytes=-'])(
    'refuses %s with 416 and the size',
    async (range) => {
      const { owner, slug } = await seedFileOwner();
      const file = await uploadFile(slug, textOf('0123456789'), { as: owner, name: 'n.txt' });
      const response = await call('GET', `${P}/${slug}/attachments/${file.id}/content`, undefined, {
        as: owner,
        headers: { Range: range },
      });
      await expectProblem(response, 416, 'range-not-satisfiable');
      expect(response.headers.get('content-range')).toBe('bytes */10');
    },
  );
});

describe('HEAD on the content route (#1577)', () => {
  it('answers the headers from the row, never fetching the object or spending a read', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, textOf('0123456789'), { as: owner, name: 'n.txt' });
    const fetched: string[] = [];
    const real = files();
    const watched = new Proxy(real, {
      get(target, property: string | symbol) {
        if (property === 'get' || property === 'head') {
          return (...args: unknown[]) => {
            fetched.push(String(property));
            return Reflect.apply(Reflect.get(target, property) as (...a: unknown[]) => unknown, target, args);
          };
        }
        const member: unknown = Reflect.get(target, property);
        return typeof member === 'function' ? (member as (...a: unknown[]) => unknown).bind(target) : member;
      },
    });
    const bindings = { ...(env as ApiEnv), FILES: watched };
    const before = await env.DB.prepare(`SELECT reads FROM attachment_usage WHERE account_id = ?1`)
      .bind(owner.account.id)
      .first<{ reads: number }>();
    const path = `${P}/${slug}/attachments/${file.id}/content`;
    const whole = await call('HEAD', path, undefined, { as: owner, bindings });
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-length')).toBe('10');
    expect(whole.headers.get('content-type')).toBe('application/octet-stream');
    expect(whole.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await whole.text()).toBe('');
    const part = await call('HEAD', path, undefined, {
      as: owner,
      bindings,
      headers: { Range: 'bytes=2-4' },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(fetched, 'no R2 call').toEqual([]);
    const after = await env.DB.prepare(`SELECT reads FROM attachment_usage WHERE account_id = ?1`)
      .bind(owner.account.id)
      .first<{ reads: number }>();
    expect(after?.reads ?? 0, 'no read taken from the budget').toBe(before?.reads ?? 0);
    // The reader rule still decides: a member does not see an unsent file (HEAD carries no body to name the problem).
    const member = await memberOf(owner);
    expect((await call('HEAD', path, undefined, { as: member })).status).toBe(404);
  });
});

describe('who reads a file (F1, F2)', () => {
  it('keeps an unsent file its uploader’s, and shows a sent one to the account', async () => {
    const { owner, slug } = await seedFileOwner();
    const member = await memberOf(owner);
    const coOwner = await coOwnerOf(owner);
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const path = `${P}/${slug}/attachments/${file.id}`;
    for (const reader of [member, coOwner]) {
      await expectProblem(await call('GET', path, undefined, { as: reader }), 404, 'attachment-not-found');
      await expectProblem(
        await call('GET', `${path}/content`, undefined, { as: reader }),
        404,
        'attachment-not-found',
      );
    }
    const item = await newItem(owner, slug, { attachments: [file.id] });
    for (const reader of [member, coOwner, owner]) {
      expect((await call('GET', path, undefined, { as: reader })).status).toBe(200);
      expect((await call('GET', `${path}/content`, undefined, { as: reader })).status).toBe(200);
      expect((await list(reader, slug, item.number)).attachments.map((entry) => entry.id)).toEqual([file.id]);
    }
  });

  it('answers another account and an unknown id exactly as a slug that does not exist', async () => {
    const { owner, slug } = await seedFileOwner();
    const stranger = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await newItem(owner, slug, { attachments: [file.id] });
    await expectProblem(
      await call('GET', `${P}/${slug}/attachments/${file.id}/content`, undefined, { as: stranger.owner }),
      404,
      'project-not-found',
    );
    // Its own project does not reach the file either.
    await expectProblem(
      await call('GET', `${P}/${stranger.slug}/attachments/${file.id}`, undefined, { as: stranger.owner }),
      404,
      'attachment-not-found',
    );
  });

  it('refuses the service identity on every route', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    for (const [method, path] of [
      ['GET', `${P}/${slug}/attachments/limits`],
      ['GET', `${P}/${slug}/attachments/${file.id}`],
      ['GET', `${P}/${slug}/attachments/${file.id}/content`],
      ['DELETE', `${P}/${slug}/attachments/${file.id}`],
      ['POST', `${P}/${slug}/attachments`],
    ] as const) {
      expect((await sendAsService(method, path, method === 'POST' ? {} : undefined)).status).toBe(403);
    }
  });

  it('refuses a member every write', async () => {
    const { owner, slug } = await seedFileOwner();
    const member = await memberOf(owner);
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const item = await newItem(owner, slug);
    await expectProblem(
      await call(
        'POST',
        `${P}/${slug}/attachments`,
        { name: 'a', sizeBytes: 1, clientKey: clientKeyOf() },
        { as: member },
      ),
      403,
      'owner-only',
    );
    await expectProblem(
      await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: member }),
      403,
      'owner-only',
    );
    await expectProblem(
      await call(
        'POST',
        `${P}/${slug}/items/${String(item.number)}/attachments`,
        { ids: [file.id] },
        { as: member },
      ),
      403,
      'attachment-link-role',
    );
  });

  describe('a job', () => {
    async function world() {
      const seeded = await seedFileOwner();
      const onItem = await uploadFile(seeded.slug, pngOf(), { as: seeded.owner });
      const item = await newItem(seeded.owner, seeded.slug, { attachments: [onItem.id] });
      const onChat = await uploadFile(seeded.slug, pngOf(), { as: seeded.owner });
      await linkToChat(seeded.slug, onChat.id);
      const unsent = await uploadFile(seeded.slug, pngOf(), { as: seeded.owner });
      return { ...seeded, item, onItem, onChat, unsent };
    }
    const content = (slug: string, id: string) => `${P}/${slug}/attachments/${id}/content`;

    it('reads a file on the runner’s own path (#1616) exactly as on the project path', async () => {
      const w = await world();
      const dev = await claimJobOf(w.owner, w.slug, 'slot-dev');
      const read = async (path: string) => {
        const response = await sendAsJob(dev.runner, dev.jobToken, 'GET', path, undefined, {
          headers: { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM, Range: 'bytes=2-9' },
        });
        const names = ['content-type', 'content-length', 'content-range', 'content-disposition'];
        return {
          status: response.status,
          headers: names.map((name) => response.headers.get(name)),
          bytes: [...new Uint8Array(await response.arrayBuffer())],
        };
      };
      const direct = await read(content(w.slug, w.onItem.id));
      expect(direct).toMatchObject({ status: 206, bytes: [...pngOf().slice(2, 10)] });
      expect(
        await read(`/api/v1/runner/jobs/${dev.jobId}/project/attachments/${w.onItem.id}/content`),
      ).toEqual(direct);
    });

    // #1577 (F21, F8): the reader rule over HTTP for the two runners it refuses, not only in the repo's spec.
    it('reads nothing on a runner of another account (a grant, ADR 0013 decision 9, simulated)', async () => {
      const w = await world();
      const dev = await claimJobOf(w.owner, w.slug, 'slot-dev');
      const stranger = await seedFileOwner();
      const granted = await enrolRunner(stranger.owner.account.id, { as: stranger.owner });
      // No claim hands another account's runner a job today, so the row is moved by hand to stand for the grant.
      await env.DB.prepare(`UPDATE jobs SET runner_id = ?1 WHERE id = ?2`).bind(granted.id, dev.jobId).run();
      const headers = { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM };
      // The job door refuses first: the claim's own scope term needs the runner's account to be the project's. The
      // reader rule's same term behind it is proven in `attachments.repo.spec.ts`, which no identity can reach here.
      await expectProblem(
        await sendAsJob(granted, dev.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, { headers }),
        403,
        'job-runner-mismatch',
      );
      await expectProblem(
        await sendAsJob(
          granted,
          dev.jobToken,
          'GET',
          `${P}/${w.slug}/items/${String(w.item.number)}/attachments`,
        ),
        403,
        'job-runner-mismatch',
      );
    });

    it('reads nothing on a GitHub Actions runner', async () => {
      const w = await world();
      const repoId = 990_000 + Math.floor(Math.random() * 9_000);
      await env.DB.prepare(
        `UPDATE projects SET repo_id = ?1, default_branch = 'main', dispatch = 'actions' WHERE slug = ?2`,
      )
        .bind(repoId, w.slug)
        .run();
      const project: ActionsProject = {
        slug: w.slug,
        accountId: w.owner.account.id,
        repoId,
        repo: `acme/${w.slug}`,
        defaultBranch: 'main',
      };
      expect(await saveAccessSource(project, 'api_key', 0)).toBe('saved');
      const jobId = await seedActionsJob(project);
      const issuer = await createTestIssuer();
      const token = await actionsToken(issuer, runClaimsOf(project, dispatchedRunOf(jobId)));
      const request = await exchangeBodyOf(token, jobId);
      const exchanged = await postExchange(request.body, issuer.bindings);
      expect(exchanged.status).toBe(200);
      const answer = (await exchanged.json()) as OidcExchangeResponse;
      const run = { id: answer.runner.id, privateKey: request.privateKey };
      const headers = { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM };
      await expectProblem(
        await sendAsJob(run, answer.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, { headers }),
        404,
        'attachment-not-found',
      );
      const listed = await sendAsJob(
        run,
        answer.jobToken,
        'GET',
        `${P}/${w.slug}/items/${String(w.item.number)}/attachments`,
      );
      expect(listed.status).toBe(200);
      expect(((await listed.json()) as AttachmentListDto).attachments).toEqual([]);
    });

    it('reads its project’s item files, chat files only as the chat job and alone, never an unsent one', async () => {
      const w = await world();
      const dev = await claimJobOf(w.owner, w.slug, 'slot-dev');
      const headers = { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM };
      expect(
        (
          await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, {
            headers,
          })
        ).status,
      ).toBe(200);
      for (const id of [w.onChat.id, w.unsent.id]) {
        await expectProblem(
          await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, id), undefined, { headers }),
          404,
          'attachment-not-found',
        );
      }
      const listed = await sendAsJob(
        dev.runner,
        dev.jobToken,
        'GET',
        `${P}/${w.slug}/items/${String(w.item.number)}/attachments`,
      );
      expect(((await listed.json()) as AttachmentListDto).attachments.map((entry) => entry.id)).toEqual([
        w.onItem.id,
      ]);
      await cancelJobsInFlight();
      // A `pm` job that is not the chat (the digest) reads no chat file: kind decides, never the role.
      const digest = await claimJobOf(w.owner, w.slug, 'digest');
      await expectProblem(
        await sendAsJob(digest.runner, digest.jobToken, 'GET', content(w.slug, w.onChat.id), undefined, {
          headers,
        }),
        404,
        'attachment-not-found',
      );
      await cancelJobsInFlight();
      const chat = await claimJobOf(w.owner, w.slug, 'chat');
      expect(
        (
          await sendAsJob(chat.runner, chat.jobToken, 'GET', content(w.slug, w.onChat.id), undefined, {
            headers,
          })
        ).status,
      ).toBe(200);
      // And the chat job reads no file of a task: none of its commands opens one.
      await expectProblem(
        await sendAsJob(chat.runner, chat.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, {
          headers,
        }),
        404,
        'attachment-not-found',
      );
    });

    it('gets 8 MiB per file and 64 MiB in all from a runner that does not stream, whatever it claims', async () => {
      const w = await world();
      const big = await uploadFile(w.slug, pngOf(4, 4, ATTACHMENT_BUFFERED_FILE_MAX_BYTES + 1), {
        as: w.owner,
      });
      await call(
        'POST',
        `${P}/${w.slug}/items/${String(w.item.number)}/attachments`,
        { ids: [big.id] },
        { as: w.owner },
      );
      const dev = await claimJobOf(w.owner, w.slug, 'slot-dev');
      await expectProblem(
        await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, big.id)),
        409,
        'runner-too-old',
      );
      for (const forged of ['Stream', 'stream, stream', '1', '']) {
        await expectProblem(
          await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, big.id), undefined, {
            headers: { [RUNNER_PROXY_HEADER]: forged },
          }),
          409,
          'runner-too-old',
        );
      }
      const streamed = await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, big.id), undefined, {
        headers: { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM },
      });
      expect(streamed.status).toBe(200);
      await streamed.arrayBuffer();
      await env.DB.prepare(`UPDATE attachment_job_usage SET bytes = ?2 WHERE job_id = ?1`)
        .bind(dev.jobId, ATTACHMENT_BUFFERED_JOB_MAX_BYTES - 63)
        .run();
      await expectProblem(
        await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, w.onItem.id)),
        409,
        'attachment-job-limit',
      );
    });

    it('stops a job at its requests', async () => {
      const w = await world();
      const dev = await claimJobOf(w.owner, w.slug, 'slot-dev');
      const headers = { [RUNNER_PROXY_HEADER]: RUNNER_PROXY_STREAM };
      expect(
        (
          await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, {
            headers,
          })
        ).status,
      ).toBe(200);
      await env.DB.prepare(`UPDATE attachment_job_usage SET requests = ?2 WHERE job_id = ?1`)
        .bind(dev.jobId, ATTACHMENT_JOB_REQUESTS_MAX)
        .run();
      await expectProblem(
        await sendAsJob(dev.runner, dev.jobToken, 'GET', content(w.slug, w.onItem.id), undefined, {
          headers,
        }),
        409,
        'attachment-job-limit',
      );
    });

    it('never uploads or deletes', async () => {
      const w = await world();
      const pm = await claimJobOf(w.owner, w.slug, 'digest');
      await expectProblem(
        await sendAsJob(pm.runner, pm.jobToken, 'POST', `${P}/${w.slug}/attachments`, {
          name: 'a',
          sizeBytes: 1,
          clientKey: clientKeyOf(),
        }),
        403,
        'owner-only',
      );
      await expectProblem(
        await sendAsJob(pm.runner, pm.jobToken, 'DELETE', `${P}/${w.slug}/attachments/${w.onItem.id}`),
        403,
        'owner-only',
      );
    });

    it('is refused by its kind before its role when it is a chat job (#1553)', async () => {
      const w = await world();
      const chat = await claimJobOf(w.owner, w.slug, 'chat');
      await expectProblem(
        await sendAsJob(chat.runner, chat.jobToken, 'DELETE', `${P}/${w.slug}/attachments/${w.onItem.id}`),
        403,
        'chat-kind',
      );
    });
  });
});

describe('who links a file (F3)', () => {
  it('links the owner’s files to a new item, a new comment and an item; a file-only comment stores [files]', async () => {
    const { owner, slug } = await seedFileOwner();
    const [first, second, third] = [
      await uploadFile(slug, pngOf(), { as: owner }),
      await uploadFile(slug, pngOf(), { as: owner }),
      await uploadFile(slug, pngOf(), { as: owner }),
    ];
    const item = await newItem(owner, slug, { attachments: [first?.id] });
    const commented = await call(
      'POST',
      `${P}/${slug}/items/${String(item.number)}/comments`,
      { attachments: [second?.id] },
      { as: owner },
    );
    expect(commented.status).toBe(201);
    const comment = (await commented.json()) as CommentDto;
    expect(comment.body).toBe(ATTACHMENT_ONLY_BODY);
    const linked = await call(
      'POST',
      `${P}/${slug}/items/${String(item.number)}/attachments`,
      { ids: [third?.id, first?.id] },
      { as: owner },
    );
    expect(linked.status).toBe(200);
    expect(((await linked.json()) as AttachmentListDto).attachments.map((entry) => entry.id)).toEqual([
      first?.id,
      second?.id,
      third?.id,
    ]);
    const listed = await list(owner, slug, item.number);
    expect(listed.placements).toEqual([
      { attachmentId: first?.id, commentId: null },
      { attachmentId: second?.id, commentId: comment.id },
      { attachmentId: third?.id, commentId: null },
    ]);
    const audit = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'attachment.linked' AND account_id = ?1`,
    )
      .bind(owner.account.id)
      .first<{ details: string }>();
    expect(JSON.parse(audit?.details ?? '{}')).toEqual({
      item: item.number,
      attachments: [third?.id, first?.id],
    });
  });

  it('lists files in the order the message named them, not the order they were uploaded', async () => {
    const { owner, slug } = await seedFileOwner();
    const uploaded: string[] = [];
    for (const name of ['first.png', 'second.png', 'third.png']) {
      uploaded.push((await uploadFile(slug, pngOf(), { as: owner, name })).id);
    }
    const [first, second, third] = uploaded as [string, string, string];
    const item = await newItem(owner, slug, { attachments: [third, first, second] });
    const listed = await list(owner, slug, item.number);
    expect(listed.placements.map(({ attachmentId }) => attachmentId)).toEqual([third, first, second]);
    expect(listed.attachments.map(({ id }) => id)).toEqual([third, first, second]);
  });

  it('refuses another owner’s unsent file, an unfinished one and an unknown id, writing nothing', async () => {
    const { owner, slug } = await seedFileOwner();
    const coOwner = await coOwnerOf(owner);
    const theirs = await uploadFile(slug, pngOf(), { as: coOwner });
    const unfinished = (await createFile(slug, pngOf(), { as: owner })).attachment;
    const item = await newItem(owner, slug);
    const before = await env.DB.prepare(`SELECT COUNT(*) AS n FROM comments`).first<{ n: number }>();
    for (const [id, status, type] of [
      [theirs.id, 404, 'attachment-not-found'],
      [unfinished.id, 409, 'attachment-not-linkable'],
      ['01M6YSNJ00000000000000ZZZZ', 404, 'attachment-not-found'],
    ] as const) {
      await expectProblem(
        await call(
          'POST',
          `${P}/${slug}/items/${String(item.number)}/comments`,
          { body: 'see', attachments: [id] },
          { as: owner },
        ),
        status,
        type,
      );
      await expectProblem(
        await call(
          'POST',
          `${P}/${slug}/items`,
          { kind: 'chore', title: 'x', attachments: [id] },
          { as: owner },
        ),
        status,
        type,
      );
      await expectProblem(
        await call(
          'POST',
          `${P}/${slug}/items/${String(item.number)}/attachments`,
          { ids: [id] },
          { as: owner },
        ),
        status,
        type,
      );
    }
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM comments`).first()).toEqual(before);
    // Once the co-owner sends it, the owner may carry it over to another item.
    await newItem(coOwner, slug, { attachments: [theirs.id] });
    expect(
      (
        await call(
          'POST',
          `${P}/${slug}/items/${String(item.number)}/attachments`,
          { ids: [theirs.id] },
          { as: owner },
        )
      ).status,
    ).toBe(200);
  });

  it('refuses the member from every job role on items and comments, and every role but pm on the link route', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const item = await newItem(owner, slug, { attachments: [file.id] });
    const asRole = (role: string) => ({
      Authorization: `Bearer local-job.${btoa(
        JSON.stringify({ role, project_slug: slug, job_id: 'job-1', items: [item.number] }),
      )
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')}`,
    });
    for (const role of JOB_ROLES) {
      const headers = asRole(role);
      await expectProblem(
        await call(
          'POST',
          `${P}/${slug}/items`,
          { kind: 'chore', title: 'x', attachments: [file.id] },
          { headers },
        ),
        403,
        'attachment-link-role',
      );
      await expectProblem(
        await call(
          'POST',
          `${P}/${slug}/items/${String(item.number)}/comments`,
          { kind: 'note', body: 'x', attachments: [file.id] },
          { headers },
        ),
        403,
        'attachment-link-role',
      );
      const linked = await call(
        'POST',
        `${P}/${slug}/items/${String(item.number)}/attachments`,
        { ids: [file.id] },
        { headers },
      );
      // The stand-in has no runner, so the reader rule refuses even the pm: the role passes, the file does not.
      await expectProblem(
        linked,
        role === 'pm' ? 404 : 403,
        role === 'pm' ? 'attachment-not-found' : 'attachment-link-role',
      );
    }
  });

  it('lets a pm job link a file it reads to another task, audited with ids', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await newItem(owner, slug, { attachments: [file.id] });
    const item = await newItem(owner, slug);
    const pm = await claimJobOf(owner, slug, 'digest');
    const linked = await sendAsJob(
      pm.runner,
      pm.jobToken,
      'POST',
      `${P}/${slug}/items/${String(item.number)}/attachments`,
      { ids: [file.id] },
    );
    expect(linked.status).toBe(200);
    const audit = await env.DB.prepare(
      `SELECT actor_kind, details FROM audit_events WHERE kind = 'attachment.linked' AND account_id = ?1`,
    )
      .bind(owner.account.id)
      .first<{ actor_kind: string; details: string }>();
    expect(audit?.actor_kind).toBe('job');
    expect(audit?.details).not.toContain('shot.png');
  });

  it('refuses a chat job the link, though it reads the file (#1553: it writes its replies only)', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await linkToChat(slug, file.id);
    const item = await newItem(owner, slug);
    const chat = await claimJobOf(owner, slug, 'chat');
    await expectProblem(
      await sendAsJob(
        chat.runner,
        chat.jobToken,
        'POST',
        `${P}/${slug}/items/${String(item.number)}/attachments`,
        { ids: [file.id] },
      ),
      403,
      'chat-kind',
    );
    const links = await env.DB.prepare(
      `SELECT count(*) AS n FROM attachment_links WHERE attachment_id = ?1 AND item_id IS NOT NULL`,
    )
      .bind(file.id)
      .first();
    expect(links).toEqual({ n: 0 });
  });

  it('keeps answers without the member as before, and covers the member by the idempotency key', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const item = await newItem(owner, slug);
    const key = 'files-replay-key-1';
    const path = `${P}/${slug}/items/${String(item.number)}/comments`;
    const first = await call(
      'POST',
      path,
      { body: 'look', attachments: [file.id] },
      { as: owner, headers: { 'Idempotency-Key': key } },
    );
    expect(first.status).toBe(201);
    const replay = await call(
      'POST',
      path,
      { body: 'look', attachments: [file.id] },
      { as: owner, headers: { 'Idempotency-Key': key } },
    );
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    await expectProblem(
      await call('POST', path, { body: 'look' }, { as: owner, headers: { 'Idempotency-Key': key } }),
      422,
      'idempotency-key-reused',
    );
    expect((await list(owner, slug, item.number)).attachments).toHaveLength(1);
  });
});

describe('the daily budgets (F20)', () => {
  it('stops one account at its half of the writes, while another still writes and deletes', async () => {
    const { owner, slug } = await seedFileOwner();
    const other = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const share = accountShareOf(attachmentEnvironmentLimitsOf('local').writesPerDay);
    await setUsage(owner.account.id, { writes: share });
    const refused = await call(
      'POST',
      `${P}/${slug}/attachments`,
      { name: 'a', sizeBytes: 1, clientKey: clientKeyOf() },
      { as: owner },
    );
    await expectProblem(refused, 503, 'attachments-budget');
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(
      (await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner })).status,
      'deleting is never budgeted',
    ).toBe(204);
    await uploadFile(other.slug, pngOf(), { as: other.owner });
  });

  it('stops every account once the environment’s writes are used', async () => {
    const { owner, slug } = await seedFileOwner();
    const other = await seedFileOwner();
    const { writesPerDay } = attachmentEnvironmentLimitsOf('local');
    await setUsage(owner.account.id, { writes: accountShareOf(writesPerDay) });
    await setUsage(other.owner.account.id, { writes: writesPerDay - accountShareOf(writesPerDay) });
    const third = await seedFileOwner();
    await expectProblem(
      await call(
        'POST',
        `${P}/${third.slug}/attachments`,
        { name: 'a', sizeBytes: 1, clientKey: clientKeyOf() },
        { as: third.owner },
      ),
      503,
      'attachments-budget',
    );
    expect(slug).not.toBe(third.slug);
  });

  it('stops a part and a complete at the edge, and the reads at theirs', async () => {
    const { owner, slug } = await seedFileOwner();
    const { writesPerDay, readsPerDay } = attachmentEnvironmentLimitsOf('local');
    const bytes = textOf('0123456789');
    const upload = await createFile(slug, bytes, { as: owner, name: 'n.txt' });
    await setUsage(owner.account.id, { writes: accountShareOf(writesPerDay) });
    await expectProblem(
      await call('PUT', `${P}/${slug}/attachments/${upload.attachment.id}/parts/1`, bytes, { as: owner }),
      503,
      'attachments-budget',
    );
    await setUsage(owner.account.id, { writes: accountShareOf(writesPerDay) - 1 });
    const parts = await sendParts(slug, upload, bytes, { as: owner });
    await expectProblem(
      await call(
        'POST',
        `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
        { parts },
        { as: owner },
      ),
      503,
      'attachments-budget',
    );
    await setUsage(owner.account.id, { writes: 0 });
    expect(
      (
        await call(
          'POST',
          `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
          { parts },
          { as: owner },
        )
      ).status,
    ).toBe(200);
    await setUsage(owner.account.id, { reads: accountShareOf(readsPerDay) - 1 });
    const content = `${P}/${slug}/attachments/${upload.attachment.id}/content`;
    expect((await call('GET', content, undefined, { as: owner })).status).toBe(200);
    await expectProblem(await call('GET', content, undefined, { as: owner }), 503, 'attachments-budget');
    expect(
      (await call('GET', `${P}/${slug}/attachments/${upload.attachment.id}`, undefined, { as: owner }))
        .status,
      'metadata reads no R2',
    ).toBe(200);
  });
});

describe('DELETE …/attachments/:id', () => {
  it('deletes a sent file with its frames, audits ids, and a repeat is 404', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner, name: 'secret.png' });
    const item = await newItem(owner, slug, { attachments: [file.id] });
    const path = `${P}/${slug}/attachments/${file.id}`;
    expect((await call('DELETE', path, undefined, { as: owner })).status).toBe(204);
    await expectProblem(await call('DELETE', path, undefined, { as: owner }), 404, 'attachment-not-found');
    await expectProblem(
      await call('GET', `${path}/content`, undefined, { as: owner }),
      404,
      'attachment-not-found',
    );
    expect((await list(owner, slug, item.number)).attachments).toMatchObject([
      { id: file.id, state: 'deleted', deletedReason: 'owner' },
    ]);
    const audit = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'attachment.deleted' AND target = ?1`,
    )
      .bind(file.id)
      .first<{ details: string }>();
    expect(audit?.details).not.toContain('secret');
    const purge = await env.DB.prepare(`SELECT object_key FROM attachment_purges WHERE object_key = ?1`)
      .bind(attachmentObjectKeyOf(owner.account.id, file.id))
      .first();
    expect(purge).not.toBeNull();
  });
});

describe('logs (F19)', () => {
  it('never carry a name, an object key or an upload id', async () => {
    const { owner, slug } = await seedFileOwner();
    const lines: string[] = [];
    const name = 'SENTINEL-NAME-1555.png';
    const upload = await createFile(slug, pngOf(), { as: owner, name, logSink: (line) => lines.push(line) });
    const parts = await sendParts(slug, upload, pngOf(), { as: owner, logSink: (line) => lines.push(line) });
    await call(
      'POST',
      `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
      { parts },
      { as: owner, logSink: (line) => lines.push(line) },
    );
    const row = await env.DB.prepare(`SELECT upload_id FROM attachments WHERE id = ?1`)
      .bind(upload.attachment.id)
      .first<{ upload_id: string }>();
    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    expect(text).not.toContain('SENTINEL-NAME');
    expect(text).not.toContain(attachmentObjectKeyOf(owner.account.id, upload.attachment.id));
    expect(text).not.toContain(row?.upload_id ?? 'no-upload-id');
  });
});

describe('CSRF on the part route (F10)', () => {
  it('refuses a cross-site part and a part sent as text or a form', async () => {
    const { owner, slug } = await seedFileOwner();
    const bytes = textOf('0123456789');
    const upload = await createFile(slug, bytes, { as: owner, name: 'n.txt' });
    const path = `${P}/${slug}/attachments/${upload.attachment.id}/parts/1`;
    await expectProblem(
      await call('PUT', path, bytes, { as: owner, headers: { 'Sec-Fetch-Site': 'cross-site' } }),
      403,
      'csrf',
    );
    await expectProblem(
      await call('PUT', path, bytes, { as: owner, headers: { 'Content-Type': 'text/plain' } }),
      415,
      'unsupported-media-type',
    );
    await expectProblem(
      await call('PUT', path, bytes, {
        as: owner,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      }),
      415,
      'unsupported-media-type',
    );
  });
});
