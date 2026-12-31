import { TestBed } from '@angular/core/testing';
import { DeviceReader, personKeyOf, READER_KEY } from '@console/shared/platform';
import {
  emptyPersistedState,
  parsePersistedState,
  PERSISTED_STATE_NAME,
  TASK_DRAFTS_MAX,
  type PersistedStateV1,
} from './persisted-state.model';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  PersistedStateStorage,
} from './persisted-state.storage';
import { PERSISTED_STATE_WRITE_DELAY_MS, PersistedStateStore } from './persisted-state.store';

describe('PersistedStateStore', () => {
  function setup(storage: PersistedStateStorage = memoryPersistedStateStorage()) {
    TestBed.configureTestingModule({ providers: [{ provide: PERSISTED_STATE_STORAGE, useValue: storage }] });
    return { store: TestBed.inject(PersistedStateStore), storage };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts from the stored state and round-trips a change', () => {
    const stored = memoryPersistedStateStorage(
      JSON.stringify({ ...emptyPersistedState(), activeSlug: 'a', pinned: ['a'] }),
    );
    const { store, storage } = setup(stored);
    expect(store.activeSlug()).toBe('a');
    expect(store.pinned()).toEqual(['a']);

    store.setLastPath('a', 'chat');
    store.setScroll('a', 'chat', 340);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);

    expect(parsePersistedState(storage.read()).projects['a']).toEqual({
      lastPath: 'chat',
      scroll: { chat: 340 },
      chatDraft: '',
    });
  });

  it('writes at most once per window for scroll and path updates', () => {
    const storage = memoryPersistedStateStorage();
    const write = vi.spyOn(storage, 'write');
    const { store } = setup(storage);

    store.setScroll('a', 'questions', 10);
    store.setScroll('a', 'questions', 20);
    store.setLastPath('a', 'questions');
    expect(write).not.toHaveBeenCalled();

    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);
    expect(write).toHaveBeenCalledTimes(1);
    expect(parsePersistedState(storage.read()).projects['a']?.scroll['questions']).toBe(20);
  });

  it('writes the chat draft immediately', () => {
    const storage = memoryPersistedStateStorage();
    const { store } = setup(storage);

    store.setChatDraft('a', 'unsent');

    expect(parsePersistedState(storage.read()).projects['a']?.chatDraft).toBe('unsent');
  });

  it('writes the quick task draft immediately, and clears it once sent (#107)', () => {
    const storage = memoryPersistedStateStorage();
    const { store } = setup(storage);
    const draft = {
      slug: 'team-console',
      title: 'Fix the footer',
      body: '',
      kind: 'bug' as const,
      sprintTarget: 'next' as const,
      idempotencyKey: 'key-1',
      savedAt: '2026-11-14T10:00:00.000Z',
    };

    store.setQuickTaskDraft(draft);
    expect(store.quickTaskDraft()).toEqual(draft);
    expect(parsePersistedState(storage.read()).quickTaskDraft).toEqual(draft);

    store.clearQuickTaskDraft();
    expect(store.quickTaskDraft()).toBeUndefined();
    expect(parsePersistedState(storage.read())).not.toHaveProperty('quickTaskDraft');
  });

  it('leaves the state untouched when clearing an already-empty quick task draft', () => {
    const storage = memoryPersistedStateStorage();
    const write = vi.spyOn(storage, 'write');
    const { store } = setup(storage);

    store.clearQuickTaskDraft();

    expect(write).not.toHaveBeenCalled();
    expect(store.quickTaskDraft()).toBeUndefined();
  });

  it('flushes pending changes when the page is hidden', () => {
    const storage = memoryPersistedStateStorage();
    const { store } = setup(storage);
    store.setActiveSlug('b');
    expect(storage.read()).toBeNull();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(parsePersistedState(storage.read()).activeSlug).toBe('b');
  });

  it('flushes pending changes on pagehide', () => {
    const storage = memoryPersistedStateStorage();
    const { store } = setup(storage);
    store.setActiveSlug('c');

    window.dispatchEvent(new Event('pagehide'));

    expect(parsePersistedState(storage.read()).activeSlug).toBe('c');
  });

  it('discards a stored state with an old version or a wrong shape and starts fresh', () => {
    const { store } = setup(memoryPersistedStateStorage(JSON.stringify({ version: 0, activeSlug: 'a' })));
    expect(store.activeSlug()).toBeNull();
    expect(store.projects()).toEqual({});
  });

  it('keeps the board tab per project', () => {
    const { store, storage } = setup();

    store.setBoardTab('a', 'runs');
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);

    expect(parsePersistedState(storage.read()).projects['a']?.boardTab).toBe('runs');
    expect(store.projectState('b')?.boardTab).toBeUndefined();
  });

  it('keeps the open board folders per project, as a set regardless of order (#562)', () => {
    const storage = memoryPersistedStateStorage();
    const write = vi.spyOn(storage, 'write');
    const { store } = setup(storage);

    store.setBoardFolders('a', ['sprint:12', 'backlog']);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);
    expect(parsePersistedState(storage.read()).projects['a']?.boardFolders).toEqual(['sprint:12', 'backlog']);

    // Same set, different order: no write.
    write.mockClear();
    store.setBoardFolders('a', ['backlog', 'sprint:12']);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);
    expect(write).not.toHaveBeenCalled();

    store.setBoardFolders('a', ['backlog']);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);
    expect(parsePersistedState(storage.read()).projects['a']?.boardFolders).toEqual(['backlog']);
  });

  it('toggles pins in pin order and the collapsed flag', () => {
    const { store } = setup();

    store.togglePin('b');
    store.togglePin('a');
    expect(store.pinned()).toEqual(['b', 'a']);
    expect(store.isPinned('a')).toBe(true);

    store.togglePin('b');
    expect(store.pinned()).toEqual(['a']);

    store.setCollapsed(true);
    expect(store.collapsed()).toBe(true);
  });

  it('prunes projects, pins and the active slug that are no longer active', () => {
    const { store } = setup();
    store.setActiveSlug('gone');
    store.togglePin('gone');
    store.togglePin('kept');
    store.setLastPath('gone', 'chat');
    store.setLastPath('kept', 'board');

    store.prune(['kept']);

    expect(store.activeSlug()).toBeNull();
    expect(store.pinned()).toEqual(['kept']);
    expect(Object.keys(store.projects())).toEqual(['kept']);
  });

  it('swallows a storage write failure, reports it once and keeps working in memory', () => {
    const storage: PersistedStateStorage = {
      read: () => null,
      write: () => {
        throw new DOMException('quota', 'QuotaExceededError');
      },
      isOpen: () => true,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { store } = setup(storage);

    expect(() => store.setChatDraft('a', 'one')).not.toThrow();
    expect(() => store.setChatDraft('a', 'two')).not.toThrow();

    expect(store.projectState('a')?.chatDraft).toBe('two');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ignores updates that change nothing, so no write is scheduled', () => {
    const storage = memoryPersistedStateStorage();
    const write = vi.spyOn(storage, 'write');
    const { store } = setup(storage);

    store.setActiveSlug(null);
    store.setCollapsed(false);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);

    expect(write).not.toHaveBeenCalled();
  });

  it('keeps a task draft per item at once, part by part, and drops it when both parts are gone (#435)', () => {
    const { store, storage } = setup();
    store.setTaskDraft(
      'a',
      7,
      { edit: { title: 'New title', body: 'Text', baseVersion: 3 } },
      '2026-11-05T10:00:00Z',
    );
    store.setTaskDraft('a', 7, { comment: '/approve please' }, '2026-11-05T10:01:00Z');
    expect(parsePersistedState(storage.read()).projects['a']?.taskDrafts).toEqual({
      '7': {
        edit: { title: 'New title', body: 'Text', baseVersion: 3 },
        comment: '/approve please',
        savedAt: '2026-11-05T10:01:00Z',
      },
    });
    store.setTaskDraft('a', 7, { edit: null });
    expect(store.taskDraftOf('a', 7)?.edit).toBeUndefined();
    store.setTaskDraft('a', 7, { comment: null });
    expect(store.taskDraftOf('a', 7)).toBeUndefined();
    expect(parsePersistedState(storage.read()).projects['a']?.taskDrafts).toEqual({});
  });

  it('keeps at most TASK_DRAFTS_MAX task drafts per project, newest first', () => {
    const { store } = setup();
    for (let n = 1; n <= TASK_DRAFTS_MAX + 2; n += 1) {
      store.setTaskDraft(
        'a',
        n,
        { comment: `c${String(n)}` },
        `2026-11-05T10:${String(n).padStart(2, '0')}:00Z`,
      );
    }
    expect(store.taskDraftOf('a', 1)).toBeUndefined();
    expect(store.taskDraftOf('a', 2)).toBeUndefined();
    expect(store.taskDraftOf('a', TASK_DRAFTS_MAX + 2)?.comment).toBe(`c${String(TASK_DRAFTS_MAX + 2)}`);
  });

  // #1649: a device that chose a look before the console had one keeps its other state; the key leaves on the next write.
  it('drops a stored skin on read and does not write it back', () => {
    const stored = memoryPersistedStateStorage(
      JSON.stringify({ ...emptyPersistedState(), activeSlug: 'a', skin: 'classic' }),
    );
    const { store, storage } = setup(stored);
    expect(store.activeSlug()).toBe('a');
    expect(store).not.toHaveProperty('skin');

    store.setCollapsed(true);
    vi.advanceTimersByTime(PERSISTED_STATE_WRITE_DELAY_MS);

    expect(JSON.parse(storage.read() ?? 'null')).toEqual({
      ...emptyPersistedState(),
      activeSlug: 'a',
      collapsed: true,
    });
  });

  describe('team view (#1155)', () => {
    it('is the graph until the owner switches to the steps', () => {
      expect(setup().store.teamView()).toBe('graph');
    });

    it('keeps the choice for the device and writes nothing when it does not change', () => {
      const { store, storage } = setup();
      const write = vi.spyOn(storage, 'write');
      store.setTeamView('graph');
      vi.runAllTimers();
      expect(write).not.toHaveBeenCalled();
      store.setTeamView('steps');
      vi.runAllTimers();
      expect(store.teamView()).toBe('steps');
      expect(parsePersistedState(storage.read()).teamView).toBe('steps');
    });
  });

  it('keeps for the device whether the reader owns an account, and writes only a change (#1689)', () => {
    const { store, storage } = setup();
    expect(store.ownsAccount()).toBeUndefined();
    store.setOwnsAccount(false);
    vi.runAllTimers();
    expect(parsePersistedState(storage.read()).ownsAccount).toBe(false);
    const write = vi.spyOn(storage, 'write');
    store.setOwnsAccount(false);
    vi.runAllTimers();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps for the device whether the shell showed the stop row (#1689)', () => {
    const { store, storage } = setup();
    expect(store.showsStop()).toBe(false);
    store.setShowsStop(true);
    vi.runAllTimers();
    expect(parsePersistedState(storage.read()).showsStop).toBe(true);
  });

  describe('two tabs of one browser (#1689)', () => {
    const inOtherTab = (storage: PersistedStateStorage, change: Partial<PersistedStateV1>): void =>
      storage.write(JSON.stringify({ ...parsePersistedState(storage.read()), ...change }));

    it('a late write leaves what the other tab chose since, also when the page is left before the write', () => {
      const { store, storage } = setup();
      store.setTeamView('steps');
      store.flush();
      store.setOwnsAccount(true);
      inOtherTab(storage, { teamView: 'graph', collapsed: true });
      window.dispatchEvent(new Event('pagehide'));
      expect(parsePersistedState(storage.read())).toMatchObject({
        teamView: 'graph',
        collapsed: true,
        ownsAccount: true,
      });
    });

    it('a draft written here leaves the other tab’s draft of another project', () => {
      const { store, storage } = setup();
      store.setChatDraft('a', 'mine');
      inOtherTab(storage, {
        projects: {
          ...parsePersistedState(storage.read()).projects,
          b: { lastPath: '', scroll: {}, chatDraft: 'theirs' },
        },
      });
      store.setChatDraft('a', 'mine, longer');
      const { projects } = parsePersistedState(storage.read());
      expect(projects['a']?.chatDraft).toBe('mine, longer');
      expect(projects['b']?.chatDraft).toBe('theirs');
    });

    it('a project pinned in both tabs stays pinned, once', () => {
      const { store, storage } = setup();
      store.setCollapsed(true);
      store.togglePin('a');
      inOtherTab(storage, { pinned: ['a', 'b'] });
      vi.runAllTimers();
      expect(parsePersistedState(storage.read()).pinned).toEqual(['a', 'b']);
    });
  });

  it('after a failed write the next one brings everything the failed one held', () => {
    const { store, storage } = setup();
    store.setChatDraft('a', 'kept');
    vi.spyOn(console, 'warn').mockReturnValue();
    vi.spyOn(storage, 'write').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    store.setTeamView('steps');
    store.flush();
    store.setChatDraft('a', 'kept, longer');
    expect(parsePersistedState(storage.read())).toMatchObject({
      teamView: 'steps',
      projects: { a: { chatDraft: 'kept, longer' } },
    });
  });

  describe('whose state it is', () => {
    const ANN = 'a'.repeat(32);
    const BEN = 'b'.repeat(32);
    const KEY = personKeyOf(ANN, PERSISTED_STATE_NAME);
    const stored = () => parsePersistedState(localStorage.getItem(KEY));
    const answer = (id: string): void => {
      const reader = TestBed.inject(DeviceReader);
      reader.seen(id, reader.askedAt());
    };

    beforeEach(() => {
      localStorage.setItem(READER_KEY, ANN);
      localStorage.setItem(
        KEY,
        JSON.stringify({
          ...emptyPersistedState(),
          pinned: ['a'],
          projects: { a: { lastPath: 'chat', scroll: {}, chatDraft: 'typed before' } },
        }),
      );
    });

    afterEach(() => localStorage.clear());

    it('holds it back after an expired session, then brings it all back to the same person, later changes on top', () => {
      TestBed.inject(DeviceReader).unconfirm();
      const store = TestBed.inject(PersistedStateStore);
      expect(store.pinned()).toEqual([]);
      expect(store.projectState('a')).toBeUndefined();
      store.setTeamView('steps');
      vi.runAllTimers();
      expect(stored().teamView).toBeUndefined();

      answer(ANN);
      expect(store.pinned()).toEqual(['a']);
      expect(store.projectState('a')?.chatDraft).toBe('typed before');
      expect(store.teamView()).toBe('steps');
      expect(stored()).toMatchObject({ pinned: ['a'], teamView: 'steps' });
    });

    it('never writes one person’s changes once another one signed in, also when the page is left', () => {
      const store = TestBed.inject(PersistedStateStore);
      store.setTeamView('steps');
      answer(BEN);
      localStorage.removeItem(KEY);
      localStorage.setItem(READER_KEY, BEN);
      store.setChatDraft('a', 'late');
      window.dispatchEvent(new Event('pagehide'));
      vi.runAllTimers();
      expect(localStorage.getItem(KEY)).toBeNull();
    });

    it('stores what a new device was told before its first answer once that answer names the reader', () => {
      localStorage.clear();
      const store = TestBed.inject(PersistedStateStore);
      store.setChatDraft('a', 'first words');
      expect(localStorage.getItem(KEY)).toBeNull();
      answer(ANN);
      expect(stored().projects['a']?.chatDraft).toBe('first words');
    });
  });
});
