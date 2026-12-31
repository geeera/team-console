import type { AttachmentUploadDto } from '@shared/contracts';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from './attachment.fixture';
import {
  attachmentFailureOfKind,
  type AttachmentFailureKind,
  type AttachmentResult,
} from './attachment-failure';
import { AttachmentUploads, PARALLEL_UPLOADS } from './attachment-uploads';
import type { AttachmentsApi } from './attachments.api';
import { JPEG_CLEAN_MAX_BYTES } from './jpeg-metadata';

const PART = 5_242_880;
const no = (
  kind: AttachmentFailureKind,
  retryAfterSeconds: number | null = null,
): AttachmentResult<never> => ({
  ok: false,
  failure: attachmentFailureOfKind(kind, { retryAfterSeconds }),
});
/** A file of a size without its bytes: only `size` and `slice` matter to the queue. */
function fileOf(name: string, size = 10): File {
  const file = new File(['plain text'], name, { type: 'text/plain' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

const frames = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ ms: n * 1000, picture: new Blob([`frame ${String(n)}`]) }));

function setup() {
  let online = true;
  let made = 0;
  const refusals: Partial<Record<'create' | 'part' | 'complete', AttachmentResult<never>[]>> = {};
  const gates: (() => void)[] = [];
  let isGated = false;
  const pass = (): Promise<void> => (isGated ? new Promise((go) => gates.push(go)) : Promise.resolve());
  const api = {
    create: vi.fn(
      async (
        _slug: string,
        file: { name: string; clientKey: string; frame?: { videoId: string; ms: number } },
      ) => {
        await pass();
        made += 1;
        const id = `01KD00000000000000000000${String(made).padStart(2, '0')}`;
        const value: AttachmentUploadDto = uploadFixture({ id, name: file.name });
        return refusals.create?.shift() ?? { ok: true as const, value };
      },
    ),
    part: vi.fn(async (_slug: string, _id: string, n: number) => {
      await pass();
      return refusals.part?.shift() ?? { ok: true as const, value: { n, etag: `e${String(n)}` } };
    }),
    complete: vi.fn(
      async (_slug: string, id: string) =>
        refusals.complete?.shift() ?? { ok: true as const, value: attachmentFixture({ id }) },
    ),
    remove: vi.fn(async (_slug: string, _id: string) => ({ ok: true as const, value: null })),
  };
  const framesOf = vi.fn<(video: Blob, signal: AbortSignal) => Promise<ReturnType<typeof frames>>>(async () =>
    frames(3),
  );
  const news: string[] = [];
  const uploads = new AttachmentUploads({
    api: api as unknown as AttachmentsApi,
    online: () => online,
    framesOf,
    onNews: ({ kind, row }) => news.push(`${row.name} ${kind}`),
  });
  uploads.setProject('team-console');
  const add = (...files: File[]): number =>
    uploads.add(
      files.map((file) => ({ file, name: file.name })),
      LIMITS_FIXTURE,
    );
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
  return {
    api,
    framesOf,
    uploads,
    add,
    news,
    settle,
    refusals,
    gates,
    gate: (on: boolean) => (isGated = on),
    setOnline: (value: boolean) => (online = value),
    states: () => uploads.rows().map((row) => row.state.kind),
    key: (index = 0) => uploads.rows()[index]?.key ?? '',
  };
}

describe('AttachmentUploads', () => {
  it('uploads a file in order and has its id for the message', async () => {
    const { uploads, add, api, news } = setup();
    add(fileOf('a.txt', PART * 2 + 1));
    expect(uploads.isBusy()).toBe(true);
    expect(await uploads.settled()).toBe('ready');
    expect(api.part.mock.calls.map((call) => call[2])).toEqual([1, 2, 3]);
    expect(api.complete).toHaveBeenCalledWith(
      'team-console',
      '01KD0000000000000000000001',
      [1, 2, 3].map((n) => ({ n, etag: `e${String(n)}` })),
      expect.anything(),
    );
    expect(uploads.ids()).toEqual(['01KD0000000000000000000001']);
    expect(news).toEqual(['a.txt ready']);
  });

  it('uploads only a few files at a time', async () => {
    const { add, api, gate, gates, states, settle } = setup();
    gate(true);
    add(fileOf('a'), fileOf('b'), fileOf('c'));
    await settle();
    expect(api.create).toHaveBeenCalledTimes(PARALLEL_UPLOADS);
    expect(states()).toEqual(['uploading', 'uploading', 'queued']);
    gate(false);
    gates.forEach((go) => go());
    await settle();
    expect(states()).toEqual(['ready', 'ready', 'ready']);
  });

  it('refuses an empty and a too large file without a request, and counts the files past the limit', async () => {
    const { add, api, uploads, settle } = setup();
    expect(add(fileOf('empty', 0), fileOf('big', LIMITS_FIXTURE.fileMaxBytes + 1))).toBe(0);
    await settle();
    expect(uploads.rows().map((row) => row.state)).toMatchObject([
      { kind: 'failed', failure: { kind: 'empty' }, canRetry: false },
      { kind: 'failed', failure: { kind: 'too-large' }, canRetry: false },
    ]);
    expect(api.create).not.toHaveBeenCalled();
    expect(add(...Array.from({ length: 10 }, (_, n) => fileOf(String(n))))).toBe(2);
    expect(uploads.rows()).toHaveLength(10);
  });

  it('goes on from the last finished part under the same reservation', async () => {
    const { add, api, uploads, refusals, key } = setup();
    api.part.mockImplementationOnce(async (_s, _i, n) => ({ ok: true, value: { n, etag: 'e1' } }));
    api.part.mockImplementationOnce(async () => no('connection'));
    add(fileOf('a', PART * 2));
    expect(await uploads.settled()).toBe('failed');
    expect(uploads.hasFailed()).toBe(true);
    expect(refusals).toEqual({});
    uploads.retry(key());
    expect(await uploads.settled()).toBe('ready');
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.part.mock.calls.map((call) => call[2])).toEqual([1, 2, 2]);
  });

  it('asks for the same reservation again when the first answer was lost', async () => {
    const { add, api, uploads, refusals, key } = setup();
    refusals.create = [no('connection')];
    add(fileOf('a'));
    await uploads.settled();
    uploads.retry(key());
    await uploads.settled();
    const keys = api.create.mock.calls.map((call) => call[1].clientKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('starts a new upload when the server gave the old one up', async () => {
    const { add, api, uploads, refusals, key } = setup();
    refusals.complete = [no('restart')];
    add(fileOf('a'));
    await uploads.settled();
    uploads.retry(key());
    expect(await uploads.settled()).toBe('ready');
    const keys = api.create.mock.calls.map((call) => call[1].clientKey);
    expect(keys[0]).not.toBe(keys[1]);
    expect(api.remove).toHaveBeenCalledWith('team-console', '01KD0000000000000000000001');
  });

  it('never retries a 429 or a spent day by itself; the press works once the wait is over', async () => {
    vi.useFakeTimers();
    const { add, api, uploads, refusals, key } = setup();
    refusals.create = [no('rate', 720), no('budget')];
    add(fileOf('a'), fileOf('b'));
    await vi.advanceTimersByTimeAsync(10);
    uploads.resume();
    uploads.retry(key());
    uploads.retry(key(1));
    await vi.advanceTimersByTimeAsync(719_000);
    expect(api.create).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(uploads.rows().map((row) => row.state)).toMatchObject([{ canRetry: true }, { canRetry: false }]);
    expect(api.create).toHaveBeenCalledTimes(2);
    uploads.retry(key());
    await vi.advanceTimersByTimeAsync(10);
    expect(uploads.rows()[0]?.state.kind).toBe('ready');
    vi.useRealTimers();
  });

  it('waits while offline and goes on by itself, so Send still waits for it', async () => {
    const { add, api, uploads, setOnline, settle, news } = setup();
    setOnline(false);
    add(fileOf('a'));
    await settle();
    expect(api.create).not.toHaveBeenCalled();
    setOnline(true);
    uploads.resume();
    expect(await uploads.settled()).toBe('ready');
    expect(news).toEqual(['a ready']);
  });

  it('deletes on the server what a removed row had, and stops its upload', async () => {
    const { add, api, uploads, gate, gates, settle, key } = setup();
    add(fileOf('done'));
    await uploads.settled();
    uploads.remove(key());
    expect(api.remove).toHaveBeenCalledWith('team-console', '01KD0000000000000000000001');
    gate(true);
    add(fileOf('half'));
    await settle();
    uploads.remove(key());
    gate(false);
    gates.forEach((go) => go());
    await settle();
    // The reservation arrived after the removal, so it is deleted too.
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(api.part).toHaveBeenCalledTimes(1);
    expect(uploads.rows()).toEqual([]);
  });

  it('keeps the files of a message that may have been sent, and deletes those of a dropped one', async () => {
    const { add, api, uploads } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.markSending();
    uploads.discard();
    expect(api.remove).not.toHaveBeenCalled();
    add(fileOf('b'));
    await uploads.settled();
    uploads.discard();
    expect(api.remove).toHaveBeenCalledTimes(1);
  });

  it('uploads again into the project the message now goes to', async () => {
    const { add, api, uploads } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.setProject('other');
    expect(await uploads.settled()).toBe('ready');
    expect(api.remove).toHaveBeenCalledWith('team-console', '01KD0000000000000000000001');
    expect(api.create.mock.calls.map((call) => call[0])).toEqual(['team-console', 'other']);
    expect(uploads.ids()).toEqual(['01KD0000000000000000000002']);
  });

  it('uploads anew the files a send was refused over', async () => {
    const { add, uploads, key } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.refuseReady();
    expect(uploads.hasFailed()).toBe(true);
    uploads.retry(key());
    expect(await uploads.settled()).toBe('ready');
    expect(uploads.ids()).toEqual(['01KD0000000000000000000002']);
  });

  it('never deletes the files of a send that may have landed, though a later send was refused over them', async () => {
    const { add, api, uploads, key } = setup();
    add(fileOf('a'), fileOf('b'), fileOf('c'));
    await uploads.settled();
    // The first send got no answer, so it may be stored with all three; the text is edited, and the next send is
    // refused because one of the files is gone meanwhile (deleted in another tab).
    uploads.markSending();
    uploads.markSending();
    uploads.refuseReady();
    uploads.retry(key(0));
    uploads.remove(key(1));
    expect(await uploads.settled()).toBe('failed');
    expect(api.remove).not.toHaveBeenCalled();
    // The retried row has an upload of its own now, in no message: removing it deletes that one alone.
    uploads.remove(key(0));
    expect(api.remove.mock.calls).toEqual([['team-console', '01KD0000000000000000000004']]);
    uploads.discard();
    expect(api.remove).toHaveBeenCalledTimes(1);
  });

  it('deletes the files of a first send that was refused over them: it wrote nothing', async () => {
    const { add, api, uploads, key } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.markSending();
    uploads.refuseReady();
    uploads.remove(key());
    expect(api.remove).toHaveBeenCalledTimes(1);
  });

  it('gives an earlier send that was stored its files, deleting none, and keeps the rest', async () => {
    const { add, api, uploads } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.markSending();
    add(fileOf('b'));
    await uploads.settled();
    uploads.releaseSent(['01KD0000000000000000000001']);
    expect(uploads.ids()).toEqual(['01KD0000000000000000000002']);
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('uploads anew only the files of a refused earlier send, and deletes none a later send may hold', async () => {
    const { add, api, uploads, key } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.markSending();
    add(fileOf('b'));
    await uploads.settled();
    uploads.markSending();
    expect(uploads.refuseReady(['01KD0000000000000000000001'])).toBe(true);
    expect(uploads.ids()).toEqual(['01KD0000000000000000000002']);
    uploads.remove(key(1));
    uploads.discard();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('keeps every file of an unclear send, but deletes one added after it', async () => {
    const { add, api, uploads, key } = setup();
    add(fileOf('a'));
    await uploads.settled();
    uploads.markSending();
    add(fileOf('b'));
    await uploads.settled();
    uploads.setProject('other');
    await uploads.settled();
    expect(api.remove.mock.calls).toEqual([['team-console', '01KD0000000000000000000002']]);
    uploads.remove(key(0));
    expect(api.remove).toHaveBeenLastCalledWith('other', '01KD0000000000000000000003');
  });

  it('refuses a JPEG it cannot clean, before any request', async () => {
    const { uploads, api } = setup();
    const file = new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])], 'photo.jpg');
    uploads.add([{ file, name: file.name }], LIMITS_FIXTURE);
    expect(await uploads.settled()).toBe('failed');
    expect(uploads.rows()[0]?.state).toMatchObject({ failure: { kind: 'metadata' }, canRetry: false });
    expect(api.create).not.toHaveBeenCalled();
  });

  it('refuses a JPEG too large to clean, naming the limit, before any request', async () => {
    const { uploads, api } = setup();
    const file = new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe1])], 'photo.jpg');
    Object.defineProperty(file, 'size', { value: JPEG_CLEAN_MAX_BYTES + 1 });
    uploads.add([{ file, name: file.name }], LIMITS_FIXTURE);
    expect(await uploads.settled()).toBe('failed');
    expect(uploads.rows()[0]?.state).toMatchObject({
      failure: { kind: 'metadata-size', limitBytes: JPEG_CLEAN_MAX_BYTES },
      canRetry: false,
    });
    expect(api.create).not.toHaveBeenCalled();
  });
});

describe('AttachmentUploads with a video', () => {
  const VIDEO = '01KD0000000000000000000001';

  function setupVideo() {
    const kit = setup();
    kit.api.complete.mockImplementation(async (_slug, id) => ({
      ok: true,
      value: attachmentFixture({ id, kind: id === VIDEO ? 'video' : 'image' }),
    }));
    return kit;
  }
  const videoRow = { kind: 'ready', attachment: { id: VIDEO } };

  it('sends the frames under the stored video before the message may go', async () => {
    const { add, api, uploads, news } = setupVideo();
    add(fileOf('clip.mp4'));
    expect(await uploads.settled()).toBe('ready');
    expect(api.create.mock.calls.slice(1).map(([, file]) => [file.name, file.frame])).toEqual([
      ['frame-01.jpg', { videoId: VIDEO, ms: 0 }],
      ['frame-02.jpg', { videoId: VIDEO, ms: 1000 }],
      ['frame-03.jpg', { videoId: VIDEO, ms: 2000 }],
    ]);
    expect(uploads.rows()[0]?.state).toMatchObject({ ...videoRow, missingFrames: null });
    expect(uploads.ids()).toEqual([VIDEO]);
    expect(news).toEqual(['clip.mp4 ready']);
  });

  it('makes frames only of what the server found to be a video', async () => {
    const { add, uploads, framesOf } = setup();
    add(new File(['plain text'], 'clip.mp4', { type: 'video/mp4' }));
    await uploads.settled();
    expect(framesOf).not.toHaveBeenCalled();
  });

  it('is busy, and gives no id, while the frames are made', async () => {
    const { add, uploads, framesOf, settle, states } = setupVideo();
    let finish: (made: ReturnType<typeof frames>) => void = () => undefined;
    framesOf.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    add(fileOf('clip.mp4'));
    await settle();
    expect(states()).toEqual(['frames']);
    expect(uploads.isBusy()).toBe(true);
    expect(uploads.ids()).toEqual([]);
    finish(frames(1));
    expect(await uploads.settled()).toBe('ready');
  });

  it('keeps a video this browser cannot play, says so and offers no second try', async () => {
    const { add, uploads, framesOf } = setupVideo();
    framesOf.mockResolvedValueOnce([]);
    add(fileOf('clip.mp4'));
    expect(await uploads.settled()).toBe('ready');
    expect(uploads.hasFailed()).toBe(false);
    expect(uploads.rows()[0]?.state).toMatchObject({
      ...videoRow,
      missingFrames: { kind: 'all', canRetry: false },
    });
  });

  it('sends only the missing frames on a retry, under the same keys', async () => {
    const { add, api, uploads, framesOf, key } = setupVideo();
    add(fileOf('clip.mp4'));
    api.part.mockResolvedValueOnce({ ok: true, value: { n: 1, etag: 'video' } });
    api.part.mockResolvedValueOnce({ ok: true, value: { n: 1, etag: 'one' } });
    api.part.mockResolvedValueOnce(no('connection') as never);
    await uploads.settled();
    expect(uploads.rows()[0]?.state).toMatchObject({ missingFrames: { kind: 'some', canRetry: true } });
    const lost = api.create.mock.calls[2]?.[1].clientKey;
    uploads.retry(key());
    expect(await uploads.settled()).toBe('ready');
    expect(uploads.rows()[0]?.state).toMatchObject({ missingFrames: null });
    expect(api.create.mock.calls.slice(3).map(([, file]) => file.name)).toEqual([
      'frame-02.jpg',
      'frame-03.jpg',
    ]);
    expect(api.create.mock.calls[3]?.[1].clientKey).toBe(lost);
    expect(framesOf).toHaveBeenCalledTimes(1);
  });

  it('stops at a spent allowance: the video goes with the frames it has', async () => {
    const { add, api, uploads, refusals } = setupVideo();
    add(fileOf('clip.mp4'));
    api.complete.mockResolvedValueOnce({ ok: true, value: attachmentFixture({ id: VIDEO, kind: 'video' }) });
    api.complete.mockImplementationOnce(async (_slug, id) => {
      refusals.create = [no('budget')];
      return { ok: true, value: attachmentFixture({ id }) };
    });
    expect(await uploads.settled()).toBe('ready');
    expect(api.create).toHaveBeenCalledTimes(3);
    expect(uploads.rows()[0]?.state).toMatchObject({ missingFrames: { kind: 'some', canRetry: false } });
  });

  it('deletes a frame that has to start over, so it keeps none of the places', async () => {
    const { add, api, uploads, key } = setupVideo();
    add(fileOf('clip.mp4'));
    api.part.mockResolvedValueOnce({ ok: true, value: { n: 1, etag: 'video' } });
    api.part.mockResolvedValueOnce(no('restart') as never);
    await uploads.settled();
    expect(api.remove).toHaveBeenCalledWith('team-console', '01KD0000000000000000000002');
    const before = api.create.mock.calls[1]?.[1].clientKey;
    uploads.retry(key());
    await uploads.settled();
    expect(api.create.mock.calls[2]?.[1].clientKey).not.toBe(before);
  });

  it('stops the frames of a removed video and deletes it', async () => {
    const { add, api, uploads, framesOf, settle, key } = setupVideo();
    let finish: (made: ReturnType<typeof frames>) => void = () => undefined;
    framesOf.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    add(fileOf('clip.mp4'));
    await settle();
    uploads.remove(key());
    expect(framesOf.mock.calls[0]?.[1].aborted).toBe(true);
    finish(frames(2));
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.remove).toHaveBeenCalledWith('team-console', VIDEO);
  });

  it('sends the frames again under the video of another project, without making them twice', async () => {
    const { add, api, uploads, framesOf } = setupVideo();
    add(fileOf('clip.mp4'));
    await uploads.settled();
    api.complete.mockImplementation(async (_slug, id) => ({
      ok: true,
      value: attachmentFixture({ id, kind: id.endsWith('05') ? 'video' : 'image' }),
    }));
    uploads.setProject('other');
    await uploads.settled();
    const again = api.create.mock.calls.slice(5);
    expect(again.map(([slug, file]) => [slug, file.frame?.videoId])).toEqual(
      Array.from({ length: 3 }, () => ['other', '01KD0000000000000000000005']),
    );
    expect(framesOf).toHaveBeenCalledTimes(1);
  });

  it('lets a refused message upload its video anew, though its frames were on their way', async () => {
    const { add, uploads, framesOf, settle, states } = setupVideo();
    let finish: (made: ReturnType<typeof frames>) => void = () => undefined;
    framesOf.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    add(fileOf('clip.mp4'));
    await settle();
    expect(uploads.refuseReady([VIDEO])).toBe(true);
    finish(frames(1));
    await settle();
    expect(states()).toEqual(['failed']);
  });
});
