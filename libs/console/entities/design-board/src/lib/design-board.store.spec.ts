import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { BOARD_FIXTURE } from './design-board.fixture';
import { DesignBoardApi } from './design-board.api';
import { DesignBoardStore } from './design-board.store';

const BOARD_URL = '/api/v1/projects/tc/designs/board';
const OTHER_URL = '/api/v1/projects/other/designs/board';
const DOC_URL = '/api/v1/projects/tc/designs/781';
const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DOC = {
  round: 'v2',
  path: 'docs/design/781-team-graph/v2/design.json',
  document: { schema: 'tc-design/v1' },
};

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('DesignBoardStore', () => {
  let http: HttpTestingController;
  let store: DesignBoardStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(DesignBoardStore);
  });

  afterEach(() => http.verify());

  it('loads the board and shows it', async () => {
    const done = store.load('tc');
    expect(store.state()).toEqual({ kind: 'loading', slug: 'tc' });
    http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
    await done;
    expect(store.state()).toMatchObject({ kind: 'ready', slug: 'tc', refreshing: false, stale: null });
    expect(store.board()?.features).toHaveLength(BOARD_FIXTURE.features.length);
  });

  it.each([
    [{ status: 0, statusText: 'Unknown Error' }, {}, 'offline'],
    [{ status: 429, statusText: 'Too Many' }, {}, 'rate-limited'],
    [
      { status: 403, statusText: 'Forbidden' },
      { type: `${PROBLEM_TYPE_PREFIX}github-rate-limit`, title: 'x', status: 403 },
      'rate-limited',
    ],
    [
      { status: 409, statusText: 'Conflict' },
      { type: `${PROBLEM_TYPE_PREFIX}github-app-not-installed`, title: 'x', status: 409 },
      'not-installed',
    ],
    [{ status: 502, statusText: 'Bad Gateway' }, {}, 'unavailable'],
  ])('words a failed first read (%o) as %s', async (status, body, failure) => {
    const done = store.load('tc');
    http.expectOne(BOARD_URL).flush(body, status);
    await done;
    expect(store.state()).toEqual({ kind: 'failed', slug: 'tc', failure });
  });

  it('fails a body of the wrong shape as unavailable', async () => {
    const done = store.load('tc');
    http.expectOne(BOARD_URL).flush({ features: 'no' });
    await done;
    expect(store.state()).toEqual({ kind: 'failed', slug: 'tc', failure: 'unavailable' });
  });

  it('keeps the board on screen while «Проверить снова» reads, and after a failed refresh marks it stale', async () => {
    const first = store.load('tc');
    http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
    await first;
    const again = store.checkAgain();
    expect(store.state()).toMatchObject({ kind: 'ready', refreshing: true });
    http.expectOne(BOARD_URL).flush({}, { status: 0, statusText: 'Unknown Error' });
    await again;
    expect(store.state()).toMatchObject({ kind: 'ready', refreshing: false, stale: 'offline' });
    expect(store.board()).not.toBeNull();
  });

  it('never lets an earlier project’s answer land under the next one', async () => {
    const first = store.load('tc');
    const second = store.load('other');
    http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
    await first;
    expect(store.state()).toEqual({ kind: 'loading', slug: 'other' });
    http.expectOne(OTHER_URL).flush({ ...BOARD_FIXTURE, features: [] });
    await second;
    expect(store.state()).toMatchObject({ kind: 'ready', slug: 'other' });
    expect(store.board()?.features).toEqual([]);
  });

  describe('live documents', () => {
    it('reads a feature’s document once for every frame that asks', async () => {
      const a = store.liveDocOf('tc', 781);
      const b = store.liveDocOf('tc', 781);
      expect(a()).toEqual({ kind: 'loading' });
      http.expectOne(DOC_URL).flush({ issue: 781, sha: SHA, doc: DOC, docInvalid: null });
      await settle();
      expect(a()).toEqual({ kind: 'ready', doc: { round: 'v2', document: DOC.document, sha: SHA } });
      expect(b()).toEqual(a());
    });

    it('is ready with no document when the manifest has none', async () => {
      const doc = store.liveDocOf('tc', 781);
      http.expectOne(DOC_URL).flush({ issue: 781, sha: SHA, doc: null, docInvalid: null });
      await settle();
      expect(doc()).toEqual({ kind: 'ready', doc: null });
    });

    it('says why a document could not be read, and reads it again on «Проверить снова»', async () => {
      const load = store.load('tc');
      http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
      await load;
      const doc = store.liveDocOf('tc', 781);
      http.expectOne(DOC_URL).flush({}, { status: 503, statusText: 'Unavailable' });
      await settle();
      expect(doc()).toEqual({ kind: 'failed', failure: 'unavailable' });
      const again = store.checkAgain();
      expect(doc()).toEqual({ kind: 'loading' });
      http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
      http.expectOne(DOC_URL).flush({ issue: 781, sha: SHA, doc: DOC, docInvalid: null });
      await again;
      expect(doc()).toMatchObject({ kind: 'ready' });
    });

    it('keeps a shown document when its refresh fails', async () => {
      const load = store.load('tc');
      http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
      await load;
      const doc = store.liveDocOf('tc', 781);
      http.expectOne(DOC_URL).flush({ issue: 781, sha: SHA, doc: DOC, docInvalid: null });
      await settle();
      const again = store.checkAgain();
      http.expectOne(BOARD_URL).flush(BOARD_FIXTURE);
      http.expectOne(DOC_URL).flush({}, { status: 0, statusText: 'Unknown Error' });
      await again;
      expect(doc()).toMatchObject({ kind: 'ready', doc: { round: 'v2' } });
    });
  });
});

describe('DesignBoardApi', () => {
  it('reads a malformed manifest doc as no document', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const read = TestBed.inject(DesignBoardApi).liveDoc('tc', 781);
    http.expectOne(DOC_URL).flush({ issue: 781, doc: { round: 2, document: {} } });
    expect(await read).toEqual({ ok: true, value: null });
    http.verify();
  });
});
