import { TestBed } from '@angular/core/testing';
import { EarlierPush, PUSH_HOLD_KEY, PushHold } from '@console/entities/push';
import { DeviceReader, personKeyOf, READER_KEY } from '@console/shared/platform';
import { READER_CHANGE_PLATFORM, ReaderChanges } from './reader-change';
import { ReaderUpkeep } from './reader-upkeep';
import { READER_RELOAD_WINDOW_MS, ReaderHandover, UNOWNED_KEYS } from './reader-handover';

const ANN = 'a'.repeat(32);
const BEN = 'b'.repeat(32);
const DRAFT = personKeyOf(ANN, 'draft');
const BENS_DRAFT = personKeyOf(BEN, 'draft');

describe('ReaderChanges, with ReaderUpkeep', () => {
  const platform = { reload: vi.fn(), loadHandover: vi.fn(async () => ReaderHandover) };
  const push = { end: vi.fn() };

  /** One page load over the same storage. */
  async function start(answers: string | null, isUpkeepStarted = true): Promise<ReaderChanges> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: READER_CHANGE_PLATFORM, useValue: platform },
        { provide: EarlierPush, useValue: push },
      ],
    });
    const handover = TestBed.inject(ReaderChanges);
    if (isUpkeepStarted) {
      TestBed.inject(ReaderUpkeep).start();
    }
    const reader = TestBed.inject(DeviceReader);
    reader.seen(answers, reader.askedAt());
    await settle();
    return handover;
  }

  async function settle(): Promise<void> {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
  }

  beforeEach(() => {
    platform.reload.mockReset();
    push.end.mockReset();
    push.end.mockResolvedValue(true);
    localStorage.setItem(READER_KEY, ANN);
    localStorage.setItem(DRAFT, "Ann's");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('does nothing for the same person', async () => {
    await start(ANN);
    expect(push.end).not.toHaveBeenCalled();
    expect(platform.reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT)).toBe("Ann's");
  });

  it('ends push first, then drops the earlier state, then loads the page once', async () => {
    push.end.mockImplementation(async () => {
      expect(localStorage.getItem(PUSH_HOLD_KEY)).not.toBeNull();
      expect(localStorage.getItem(READER_KEY)).toBe(ANN);
      return true;
    });
    platform.reload.mockImplementation(() => {
      expect(localStorage.getItem(DRAFT)).toBeNull();
      expect(localStorage.getItem(READER_KEY)).toBe(BEN);
    });
    await start(BEN);
    expect(platform.reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(PUSH_HOLD_KEY)).toBeNull();

    await start(BEN);
    expect(push.end).toHaveBeenCalledTimes(1);
    expect(platform.reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cannot end', () => Promise.resolve(false)],
    ['fails', () => Promise.reject(new Error('push'))],
  ])(
    'lets the new person work when push %s at any start: one reload, push off, no waiting',
    async (_name, answer) => {
      vi.spyOn(console, 'error').mockReturnValue(undefined);
      push.end.mockImplementation(answer);
      await start(BEN);
      expect(platform.reload).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(DRAFT)).toBeNull();

      for (let load = 1; load <= 3; load += 1) {
        const handover = await start(BEN);
        expect(push.end).toHaveBeenCalledTimes(1 + load);
        expect(handover.isStopped()).toBe(false);
        const reader = TestBed.inject(DeviceReader);
        expect(reader.change()).toBeNull();
        expect(reader.storageOf('draft').isOpen()).toBe(true);
        expect(TestBed.inject(PushHold).isHeld()).toBe(true);
      }
      expect(platform.reload).toHaveBeenCalledTimes(1);

      push.end.mockResolvedValue(true);
      await start(BEN);
      expect(TestBed.inject(PushHold).isHeld()).toBe(false);
      expect(platform.reload).toHaveBeenCalledTimes(1);
    },
  );

  it('only loads again when another tab already handed the browser over', async () => {
    await start(ANN);
    localStorage.setItem(READER_KEY, BEN);
    localStorage.setItem(BENS_DRAFT, "Ben's");
    window.dispatchEvent(new StorageEvent('storage', { key: READER_KEY, newValue: BEN }));
    await settle();
    expect(push.end).not.toHaveBeenCalled();
    expect(platform.reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(BENS_DRAFT)).toBe("Ben's");
  });

  it('ends nothing and deletes nothing when a tab’s word is no longer true: it only loads again', async () => {
    localStorage.setItem(READER_KEY, BEN);
    localStorage.setItem(BENS_DRAFT, "Ben's");
    await start(BEN);
    // Another tab named Ann, and the browser is Ben's again by the time this page acts.
    window.dispatchEvent(new StorageEvent('storage', { key: READER_KEY, newValue: ANN }));
    await settle();
    expect(push.end).not.toHaveBeenCalled();
    expect(localStorage.getItem(READER_KEY)).toBe(BEN);
    expect(localStorage.getItem(BENS_DRAFT)).toBe("Ben's");
    expect(platform.reload).toHaveBeenCalledTimes(1);
  });

  it('never leaves the browser without a reader, and drops what an earlier tab wrote too late on the next start', async () => {
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    await start(BEN);
    expect(remove).not.toHaveBeenCalledWith(READER_KEY);
    localStorage.setItem(DRAFT, 'too late');
    await start(BEN);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it('stops when two changes keep taking turns', async () => {
    await start(BEN);
    await start(ANN);
    expect(platform.reload).toHaveBeenCalledTimes(2);
    expect((await start(BEN)).isStopped()).toBe(true);
    expect(platform.reload).toHaveBeenCalledTimes(2);
  });

  it('keeps the device’s own choices and leaves no mark behind', async () => {
    localStorage.setItem('tc.lang.v1', 'en');
    await start(BEN);
    expect(Object.keys(localStorage).sort()).toEqual(['tc.lang.v1', READER_KEY]);
  });

  // Moved here from the retired look's store (#1720 kept it there; #1649 removed the look): what names no person goes.
  describe('state from a console that did not say whose it was', () => {
    const oldState = JSON.stringify({
      version: 1,
      activeSlug: 'a',
      pinned: ['a'],
      collapsed: false,
      projects: {},
    });

    it('goes on start, the retired look with it, and the device’s own choices and the person’s state stay', async () => {
      UNOWNED_KEYS.forEach((key) => localStorage.setItem(key, '[]'));
      localStorage.setItem('tc.state.v1', oldState);
      localStorage.setItem('tc.lang.v1', 'en');
      await start(ANN);
      expect(Object.keys(localStorage).sort()).toEqual([DRAFT, 'tc.lang.v1', READER_KEY].sort());
    });

    it.each([
      ['«classic»', 'classic'],
      ['«pult»', 'pult'],
      ['a broken value', '{not a look'],
    ])('drops an old look stored as %s and changes nothing else', async (_name, value) => {
      localStorage.setItem('tc.skin.v1', value);
      await start(ANN);
      expect(localStorage.getItem('tc.skin.v1')).toBeNull();
      expect(localStorage.getItem(DRAFT)).toBe("Ann's");
      expect(platform.reload).not.toHaveBeenCalled();
    });

    it('goes again when a tab on an older console writes it', async () => {
      await start(ANN);
      localStorage.setItem('tc.state.v1', oldState);
      window.dispatchEvent(new StorageEvent('storage', { key: 'tc.state.v1', newValue: oldState }));
      expect(localStorage.getItem('tc.state.v1')).toBeNull();
      expect(localStorage.getItem(DRAFT)).toBe("Ann's");
    });

    it('a change of person with an old look stored goes as without it', async () => {
      localStorage.setItem('tc.skin.v1', 'classic');
      await start(BEN);
      expect(push.end).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(DRAFT)).toBeNull();
      expect(localStorage.getItem(READER_KEY)).toBe(BEN);
      expect(localStorage.getItem('tc.skin.v1')).toBeNull();
      expect(platform.reload).toHaveBeenCalledTimes(1);
    });
  });

  it('shows nothing of the earlier person when the change itself cannot load, and the next load finishes it', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    platform.loadHandover.mockRejectedValueOnce(new Error('chunk'));
    const first = await start(BEN);
    expect(first.isStopped()).toBe(true);
    expect(platform.reload).not.toHaveBeenCalled();

    const next = await start(BEN);
    expect(next.isStopped()).toBe(false);
    expect(platform.reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it('may load again for the same change once the window is over, and never where that cannot be remembered', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    vi.spyOn(console, 'warn').mockReturnValue(undefined);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await start(BEN);
    localStorage.setItem(READER_KEY, ANN);
    now.mockReturnValue(1_000_000 + READER_RELOAD_WINDOW_MS);
    await start(BEN);
    expect(platform.reload).toHaveBeenCalledTimes(2);

    sessionStorage.clear();
    localStorage.setItem(READER_KEY, ANN);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect((await start(BEN)).isStopped()).toBe(true);
    expect(platform.reload).toHaveBeenCalledTimes(2);
  });

  it('stops instead of looping when the same change comes back at once', async () => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    await start(BEN);
    localStorage.setItem(READER_KEY, ANN);
    const handover = await start(BEN);
    expect(platform.reload).toHaveBeenCalledTimes(1);
    expect(handover.isStopped()).toBe(true);
    expect(localStorage.getItem(READER_KEY)).toBe(BEN);
  });

  it('loads a page kept in memory again when the browser moved on, and leaves any other alone, before the upkeep has started too', async () => {
    await start(ANN, false);
    const shown = (persisted: boolean) =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
    shown(true);
    expect(platform.reload).not.toHaveBeenCalled();
    localStorage.setItem(READER_KEY, BEN);
    shown(false);
    expect(platform.reload).not.toHaveBeenCalled();
    shown(true);
    expect(platform.reload).toHaveBeenCalledTimes(1);
  });
});
