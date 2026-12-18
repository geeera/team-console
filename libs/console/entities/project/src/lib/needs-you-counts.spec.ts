import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { NeedsYouDto } from '@shared/contracts';
import { throwError } from 'rxjs';
import { ANSWERED_ITEMS_STORAGE, AnsweredItems } from './answered-items';
import {
  countNeedsYouBySlug,
  NEEDS_YOU_REFRESH_MS,
  NEEDS_YOU_URL,
  NeedsYouCounts,
  needsYouSetupsOf,
} from './needs-you-counts';
import { PROJECTS_URL, ProjectsStore } from './projects.store';

const counted = (entries: Record<string, number>): ReadonlyMap<string, number> =>
  new Map(Object.entries(entries));

describe('countNeedsYouBySlug', () => {
  it('counts items per project slug from a bare array or an items envelope', () => {
    const items = [{ project: 'a' }, { project: 'a' }, { project: { slug: 'b' } }, { project: 3 }, 'junk'];

    expect(countNeedsYouBySlug(items)).toEqual(counted({ a: 2, b: 1 }));
    expect(countNeedsYouBySlug({ items })).toEqual(counted({ a: 2, b: 1 }));
  });

  it('counts the real GET /api/v1/needs-you body (#35 NeedsYouDto), untrusted items included', () => {
    const item = (slug: string, number: number, authorTrusted: boolean): NeedsYouDto['items'][number] => ({
      section: 'question',
      number,
      key: null,
      askId: null,
      title: `#${number}`,
      url: `https://github.com/geeera/${slug}/issues/${number}`,
      ask: null,
      authorTrusted,
      category: null,
      categories: [],
      recommendation: null,
      context: null,
      project: { slug, name: slug },
      allowedCommands: ['approve', 'reject'],
    });
    const body: NeedsYouDto = {
      items: [item('team-console', 72, true), item('team-console', 90001, false), item('storify', 151, true)],
      projects: [],
      omittedProjects: [],
    };

    expect(countNeedsYouBySlug(body)).toEqual(counted({ 'team-console': 2, storify: 1 }));
  });

  it('counts slugs that are Object.prototype member names like any other slug', () => {
    const items = ['constructor', 'constructor', '__proto__', 'toString', 'hasOwnProperty'].map((slug) => ({
      project: { slug, name: slug },
    }));

    const counts = countNeedsYouBySlug({ items });

    expect(counts.get('constructor')).toBe(2);
    expect(counts.get('__proto__')).toBe(1);
    expect(counts.get('toString')).toBe(1);
    expect(counts.get('hasOwnProperty')).toBe(1);
    expect(counts.get('valueOf')).toBeUndefined();
  });

  it('gives no counts for anything else', () => {
    expect(countNeedsYouBySlug(null).size).toBe(0);
    expect(countNeedsYouBySlug({ total: 3 }).size).toBe(0);
    expect(countNeedsYouBySlug('x').size).toBe(0);
  });
});

describe('needsYouSetupsOf (#1423 C3)', () => {
  it('names the projects whose setup is unfinished, with a GitHub setup page or none', () => {
    const body = {
      items: [],
      projects: [
        { slug: 'a', setup: true, setupUrl: 'https://github.com/geeera/a/blob/HEAD/checklist.md' },
        { slug: 'b', setup: true, setupUrl: null },
        { slug: 'c', setup: false, setupUrl: null },
        { slug: 'd', setup: true, setupUrl: 'https://evil.example/phish' },
        { slug: '', setup: true },
        'junk',
      ],
    };
    expect(needsYouSetupsOf(body)).toEqual(
      new Map([
        ['a', { url: 'https://github.com/geeera/a/blob/HEAD/checklist.md' }],
        ['b', { url: null }],
        ['d', { url: null }],
      ]),
    );
  });

  it('links only an https page on github.com itself, as the URL parser reads it (#1423 S9b)', () => {
    const urlOf = (setupUrl: string): string | null =>
      needsYouSetupsOf({ projects: [{ slug: 'a', setup: true, setupUrl }] }).get('a')?.url ?? null;
    expect(urlOf('https://github.com/acme/a/issues/1')).toBe('https://github.com/acme/a/issues/1');
    expect(urlOf('https://GitHub.com/acme/a')).toBe('https://github.com/acme/a');
    expect(urlOf('https://github.com/@evil.example/x')).toBe('https://github.com/@evil.example/x');
    expect(urlOf('https://github.com.evil.example/x')).toBeNull();
    expect(urlOf('https://user:pass@github.com/acme')).toBeNull();
    expect(urlOf('https://github.com:8443/acme')).toBeNull();
    expect(urlOf('http://github.com/acme')).toBeNull();
    expect(urlOf('https://gist.github.com/acme')).toBeNull();
    expect(urlOf('github.com/acme')).toBeNull();
  });

  it('is empty for a body without projects', () => {
    expect(needsYouSetupsOf([{ project: 'a' }]).size).toBe(0);
    expect(needsYouSetupsOf(null).size).toBe(0);
  });
});

describe('NeedsYouCounts', () => {
  let counts: NeedsYouCounts;
  let http: HttpTestingController;
  const handleError = vi.fn();

  beforeEach(() => {
    handleError.mockReset();
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ANSWERED_ITEMS_STORAGE, useValue: { read: () => null, write: () => undefined } },
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
    counts = TestBed.inject(NeedsYouCounts);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refresh() reads the counts with a bodiless GET', async () => {
    const done = counts.refresh();
    const request = http.expectOne(NEEDS_YOU_URL);
    expect(request.request.method).toBe('GET');
    expect(request.request.body).toBeNull();
    request.flush([{ project: 'a' }, { project: 'a' }]);
    await done;

    expect(counts.countOf('a')).toBe(2);
    expect(counts.countOf('b')).toBe(0);
    expect(counts.total()).toBe(2);
  });

  it('knows a project’s unfinished setup from the same read, and nothing before the first one (#1423 C3)', async () => {
    expect(counts.setupOf('a')).toBeUndefined();
    const done = counts.refresh();
    http.expectOne(NEEDS_YOU_URL).flush({
      items: [],
      projects: [{ slug: 'a', setup: true, setupUrl: null }],
      omittedProjects: [],
    });
    await done;
    expect(counts.setupOf('a')).toEqual({ url: null });
    expect(counts.setupOf('b')).toBeNull();
  });

  it('leaves an archived project out of the total once the project list is known', async () => {
    const projects = TestBed.inject(ProjectsStore);
    const loaded = projects.load();
    http.expectOne(PROJECTS_URL).flush([
      {
        slug: 'a',
        repo: 'geeera/a',
        displayName: 'a',
        routineId: null,
        addedAt: '2026-09-29T00:00:00.000Z',
        archivedAt: null,
      },
      {
        slug: 'b',
        repo: 'geeera/b',
        displayName: 'b',
        routineId: null,
        addedAt: '2026-09-29T00:00:00.000Z',
        archivedAt: null,
      },
    ]);
    await loaded;
    const done = counts.refresh();
    http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }, { project: 'b' }, { project: 'b' }]);
    await done;
    expect(counts.total()).toBe(3);

    projects.remove('b');
    expect(counts.total()).toBe(1);
  });

  it('a constructor slug starts at zero, not at an Object.prototype function', () => {
    expect(counts.countOf('constructor')).toBe(0);
    expect(counts.countOf('__proto__')).toBe(0);
    expect(counts.total()).toBe(0);
  });

  it('leaves out the items answered from this device while GitHub still lists them', async () => {
    const done = counts.refresh();
    http.expectOne(NEEDS_YOU_URL).flush({
      items: [
        { project: { slug: 'tc', name: 'TC' }, number: 72 },
        { project: { slug: 'tc', name: 'TC' }, number: 73 },
      ],
    });
    await done;
    expect(counts.countOf('tc')).toBe(2);

    TestBed.inject(AnsweredItems).record({
      slug: 'tc',
      number: 72,
      command: 'approve',
      url: 'https://github.com/geeera/team-console/issues/72#issuecomment-1',
      answeredAt: new Date().toISOString(),
    });

    expect(counts.countOf('tc')).toBe(1);
    expect(counts.total()).toBe(1);
  });

  it('keeps the last counts when the endpoint is unavailable', async () => {
    const first = counts.refresh();
    http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }]);
    await first;

    const second = counts.refresh();
    http
      .expectOne(NEEDS_YOU_URL)
      .flush(
        { type: 'about:blank', title: 'Not Found', status: 404 },
        { status: 404, statusText: 'Not Found' },
      );
    await expect(second).resolves.toBeUndefined();

    expect(counts.countOf('a')).toBe(1);
  });

  describe('on a failed refresh', () => {
    const settle = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(0);
    };
    const startVisible = async (): Promise<() => void> => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const stop = counts.start();
      http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }]);
      await settle();
      return stop;
    };
    const nextPoll = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(NEEDS_YOU_REFRESH_MS);
    };

    it('keeps the last counts when offline and polls again a minute later', async () => {
      const stop = await startVisible();

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).error(new ProgressEvent('error'), { status: 0, statusText: '' });
      await settle();
      expect(counts.countOf('a')).toBe(1);

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).flush([]);
      await settle();
      expect(counts.countOf('a')).toBe(0);
      expect(handleError).not.toHaveBeenCalled();
      stop();
    });

    it('keeps the last counts on a 5xx and polls again a minute later', async () => {
      const stop = await startVisible();

      await nextPoll();
      http
        .expectOne(NEEDS_YOU_URL)
        .flush(
          { type: 'about:blank', title: 'Bad Gateway', status: 502 },
          { status: 502, statusText: 'Bad Gateway' },
        );
      await settle();
      expect(counts.countOf('a')).toBe(1);

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).flush([]);
      await settle();
      expect(handleError).not.toHaveBeenCalled();
      stop();
    });

    it('keeps the last counts on a 429 and skips polls until its Retry-After has passed', async () => {
      const stop = await startVisible();

      await nextPoll();
      http
        .expectOne(NEEDS_YOU_URL)
        .flush(
          { type: 'about:blank', title: 'Too Many Requests', status: 429 },
          { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '150' } },
        );
      await settle();
      expect(counts.countOf('a')).toBe(1);

      await nextPoll();
      await nextPoll();
      http.expectNone(NEEDS_YOU_URL);

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }, { project: 'a' }]);
      await settle();
      expect(counts.countOf('a')).toBe(2);

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).flush([]);
      await settle();
      stop();
    });

    it('keeps the last counts and stops polling once the Access session has expired', async () => {
      await startVisible();

      await nextPoll();
      http.expectOne(NEEDS_YOU_URL).flush('<html>login</html>', {
        status: 401,
        statusText: 'Unauthorized',
        headers: { 'Content-Type': 'text/html' },
      });
      await settle();
      expect(counts.countOf('a')).toBe(1);

      await vi.advanceTimersByTimeAsync(NEEDS_YOU_REFRESH_MS * 3);
      document.dispatchEvent(new Event('visibilitychange'));
      http.expectNone(NEEDS_YOU_URL);
      expect(handleError).not.toHaveBeenCalled();
    });

    it('reports a failure that is not an HTTP answer and keeps the last counts', async () => {
      const first = counts.refresh();
      http.expectOne(NEEDS_YOU_URL).flush([{ project: 'a' }]);
      await first;
      const bug = new TypeError('broken');
      vi.spyOn(TestBed.inject(HttpClient), 'get').mockReturnValue(throwError(() => bug));

      await expect(counts.refresh()).resolves.toBeUndefined();

      expect(handleError).toHaveBeenCalledWith(bug);
      expect(counts.countOf('a')).toBe(1);
    });
  });

  it('start() refreshes now, on return to the foreground and every minute while visible', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const settle = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(0);
    };
    const stop = counts.start();
    http.expectOne(NEEDS_YOU_URL).flush([]);
    await settle();

    await vi.advanceTimersByTimeAsync(NEEDS_YOU_REFRESH_MS);
    http.expectOne(NEEDS_YOU_URL).flush([]);
    await settle();

    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_REFRESH_MS * 3);
    http.expectNone(NEEDS_YOU_URL);

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectOne(NEEDS_YOU_URL).flush([]);
    await settle();

    stop();
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_REFRESH_MS * 2);
    document.dispatchEvent(new Event('visibilitychange'));
    http.expectNone(NEEDS_YOU_URL);
  });
});
