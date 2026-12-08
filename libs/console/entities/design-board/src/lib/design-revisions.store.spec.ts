import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PROBLEM_TYPE_PREFIX, type DesignRevisionDto, type DesignRevisionInput } from '@shared/contracts';
import { designRevisionOf } from './design-revisions.api';
import { DesignRevisionsStore } from './design-revisions.store';

const SHA = 'a'.repeat(40);
const LIST_URL = '/api/v1/projects/tc/designs/781/revisions';

function revision(id: string, state: DesignRevisionDto['state'] = 'open'): DesignRevisionDto {
  return {
    id,
    issue: 781,
    round: 'v3',
    baseSha: SHA,
    ops: [{ op: 'setText', id: 't1', text: 'Сейчас' }],
    comments: [],
    note: null,
    words: ['Text t1: “a” → “Сейчас” (draft)'],
    state,
    outcomeCommit: null,
    outcomeText: null,
    requestUrl: null,
    createdAt: '2026-12-07T09:00:00.000Z',
    closedAt: state === 'open' ? null : '2026-12-07T10:00:00.000Z',
  };
}

const INPUT: DesignRevisionInput = {
  round: 'v3',
  baseSha: SHA,
  ops: [{ op: 'setText', id: 't1', text: 'Сейчас' }],
  comments: [],
  note: null,
};

const problem = (slug: string, status: number, extra: object = {}) => ({
  type: `${PROBLEM_TYPE_PREFIX}${slug}`,
  title: slug,
  status,
  ...extra,
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('designRevisionOf', () => {
  it('takes the Worker’s shape and nothing else', () => {
    expect(designRevisionOf(revision('01JF0000000000000000000001'))).not.toBeNull();
    expect(designRevisionOf({ ...revision('x'), state: 'lost' })).toBeNull();
    expect(designRevisionOf({ ...revision('x'), words: [1] })).toBeNull();
    expect(designRevisionOf({ ...revision('x'), baseSha: 'abc' })).toBeNull();
    expect(designRevisionOf('nope')).toBeNull();
    expect(designRevisionOf({ ...revision('x'), requestUrl: 'javascript:alert(1)' })?.requestUrl).toBeNull();
    expect(
      designRevisionOf({ ...revision('x'), requestUrl: 'https://github.com/a/b/issues/1' })?.requestUrl,
    ).toBe('https://github.com/a/b/issues/1');
  });
});

describe('DesignRevisionsStore', () => {
  let store: DesignRevisionsStore;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    store = TestBed.inject(DesignRevisionsStore);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads an issue’s revisions; the newest is the latest', async () => {
    const loading = store.load('tc', 781);
    http.expectOne(LIST_URL).flush({ revisions: [revision('B'), revision('A', 'withdrawn')] });
    await loading;
    expect(store.latest()?.id).toBe('B');
  });

  it('puts a sent revision first and clears busy', async () => {
    const loading = store.load('tc', 781);
    http.expectOne(LIST_URL).flush({ revisions: [revision('A', 'withdrawn')] });
    await loading;
    const sending = store.send('tc', 781, INPUT);
    expect(store.isBusy()).toBe(true);
    const request = http.expectOne(LIST_URL);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(INPUT);
    request.flush(revision('B'));
    expect((await sending).ok).toBe(true);
    expect(store.isBusy()).toBe(false);
    expect(store.state()).toMatchObject({ kind: 'ready', revisions: [{ id: 'B' }, { id: 'A' }] });
  });

  it.each([
    ['design-moved', 409, {}, { kind: 'moved' }],
    ['body-secret', 422, { field: 'note' }, { kind: 'secret', field: 'note' }],
    ['design-revision-invalid', 422, { field: 'ops[2]' }, { kind: 'invalid', field: 'ops[2]' }],
  ])('words %s', async (slug, status, extra, failure) => {
    const sending = store.send('tc', 781, INPUT);
    http.expectOne(LIST_URL).flush(problem(slug, status, extra), { status, statusText: slug });
    expect(await sending).toEqual({ ok: false, failure });
  });

  it('reads the list again when a revision was already open', async () => {
    const sending = store.send('tc', 781, INPUT);
    http
      .expectOne((request) => request.method === 'POST')
      .flush(problem('design-revision-open', 409), { status: 409, statusText: 'Conflict' });
    await settle();
    http.expectOne((request) => request.method === 'GET').flush({ revisions: [revision('C')] });
    expect(await sending).toEqual({ ok: false, failure: { kind: 'open' } });
    expect(store.latest()?.id).toBe('C');
  });

  it('withdraws and shows the closed revision', async () => {
    const loading = store.load('tc', 781);
    http.expectOne(LIST_URL).flush({ revisions: [revision('B')] });
    await loading;
    const withdrawing = store.withdraw('tc', 781, 'B');
    http.expectOne(`${LIST_URL}/B/withdraw`).flush(revision('B', 'withdrawn'));
    await withdrawing;
    expect(store.latest()?.state).toBe('withdrawn');
  });

  it('fails a malformed answer as unavailable', async () => {
    const loading = store.load('tc', 781);
    http.expectOne(LIST_URL).flush({ revisions: 'no' });
    await loading;
    expect(store.state()).toEqual({ kind: 'failed', failure: { kind: 'unavailable' } });
  });
});
