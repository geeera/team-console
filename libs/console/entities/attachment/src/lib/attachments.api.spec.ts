import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from './attachment.fixture';
import { AttachmentLimits } from './attachment-limits.store';
import { attachmentContentUrl, AttachmentsApi } from './attachments.api';

const BASE = '/api/v1/projects/team-console/attachments';
const ID = attachmentFixture().id;

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(AttachmentsApi), http: TestBed.inject(HttpTestingController) };
}
const problem = (type: string, status: number, more: object = {}) => ({
  type: `https://team-console/problems/${type}`,
  title: 'x',
  status,
  ...more,
});

describe('AttachmentsApi', () => {
  it('creates, sends a part as raw octets and completes', async () => {
    const { api, http } = setup();
    const created = api.create('team-console', { name: 'a.txt', sizeBytes: 3, clientKey: 'k' });
    const create = http.expectOne(BASE);
    expect(create.request.body).toEqual({ name: 'a.txt', sizeBytes: 3, clientKey: 'k' });
    create.flush(uploadFixture());
    expect((await created).ok).toBe(true);

    const octets = new Blob(['abc']);
    const sent = api.part('team-console', ID, 1, octets);
    const part = http.expectOne(`${BASE}/${ID}/parts/1`);
    expect(part.request.method).toBe('PUT');
    expect(part.request.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(part.request.body).toBe(octets);
    part.flush({ n: 1, etag: 'e1' });
    expect(await sent).toEqual({ ok: true, value: { n: 1, etag: 'e1' } });

    const completed = api.complete('team-console', ID, [{ n: 1, etag: 'e1' }]);
    const complete = http.expectOne(`${BASE}/${ID}/complete`);
    expect(complete.request.body).toEqual({ parts: [{ n: 1, etag: 'e1' }] });
    complete.flush(attachmentFixture());
    expect(await completed).toEqual({ ok: true, value: attachmentFixture() });
  });

  it('takes a delete’s empty answer, and refuses an answer of another shape', async () => {
    const { api, http } = setup();
    const removed = api.remove('team-console', ID);
    http.expectOne(`${BASE}/${ID}`).flush(null, { status: 204, statusText: 'No Content' });
    expect(await removed).toEqual({ ok: true, value: null });

    const listed = api.ofItem('team-console', 7);
    http.expectOne('/api/v1/projects/team-console/items/7/attachments').flush({ files: [] });
    expect(await listed).toMatchObject({ ok: false, failure: { kind: 'error' } });
  });

  it.each([
    ['attachment-too-large', 413, 'too-large'],
    ['attachment-quota', 413, 'quota'],
    ['attachment-rate', 429, 'rate'],
    ['attachments-budget', 503, 'budget'],
    ['attachments-off', 503, 'off'],
    ['attachment-parts-exhausted', 409, 'restart'],
    ['attachment-storage', 502, 'connection'],
    ['attachment-not-found', 404, 'not-found'],
    ['account-owner-only', 403, 'forbidden'],
  ])('maps %s to one failure', async (type, status, kind) => {
    const { api, http } = setup();
    const created = api.create('team-console', { name: 'a', sizeBytes: 1, clientKey: 'k' });
    http.expectOne(BASE).flush(problem(type, status), { status, statusText: 'x' });
    expect(await created).toMatchObject({ ok: false, failure: { kind } });
  });

  it('carries the numbers a reason needs', async () => {
    const { api, http } = setup();
    const created = api.create('team-console', { name: 'a', sizeBytes: 1, clientKey: 'k' });
    http
      .expectOne(BASE)
      .flush(problem('attachment-quota', 413, { usedBytes: 1900, limitBytes: 2000 }), {
        status: 413,
        statusText: 'x',
      });
    expect(await created).toMatchObject({ failure: { kind: 'quota', usedBytes: 1900, limitBytes: 2000 } });

    const again = api.create('team-console', { name: 'a', sizeBytes: 1, clientKey: 'k' });
    http
      .expectOne(BASE)
      .flush(problem('attachment-rate', 429), {
        status: 429,
        statusText: 'x',
        headers: { 'Retry-After': '720' },
      });
    expect(await again).toMatchObject({ failure: { kind: 'rate', retryAfterSeconds: 720 } });
  });

  it('ends a call its signal aborted, and the request with it', async () => {
    const { api, http } = setup();
    const abort = new AbortController();
    const sent = api.part('team-console', ID, 1, new Blob(['a']), abort.signal);
    const request = http.expectOne(`${BASE}/${ID}/parts/1`);
    abort.abort();
    expect(await sent).toMatchObject({ ok: false, failure: { kind: 'cancelled' } });
    expect(request.cancelled).toBe(true);
  });

  it('encodes what goes into an address', () => {
    expect(attachmentContentUrl('a/b', 'x?y')).toBe(
      '/api/v1/projects/a%2Fb/attachments/x%3Fy/content?ngsw-bypass=1',
    );
  });
});

describe('AttachmentLimits', () => {
  it('reads a project once for every caller, and is off until then', async () => {
    const { http } = setup();
    const limits = TestBed.inject(AttachmentLimits);
    const both = Promise.all([limits.load('team-console'), limits.load('team-console')]);
    expect(limits.byProject()('team-console')).toBeNull();
    http.expectOne(`${BASE}/limits`).flush(LIMITS_FIXTURE);
    expect(await both).toEqual([LIMITS_FIXTURE, LIMITS_FIXTURE]);
    expect(limits.byProject()('team-console')).toEqual(LIMITS_FIXTURE);
    await limits.load('team-console');
    http.expectNone(`${BASE}/limits`);
  });

  it('is off when the answer says so, and asks again only after a failed read', async () => {
    const { http } = setup();
    const limits = TestBed.inject(AttachmentLimits);
    const first = limits.load('team-console');
    http.expectOne(`${BASE}/limits`).flush(null, { status: 500, statusText: 'x' });
    expect(await first).toBeNull();
    const second = limits.load('team-console');
    http.expectOne(`${BASE}/limits`).flush({ enabled: false });
    expect(await second).toBeNull();
    await limits.load('team-console');
    http.expectNone(`${BASE}/limits`);
  });
});
