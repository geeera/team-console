import { TestBed } from '@angular/core/testing';
import { PUSH_HOLD_KEY, PushHold } from '@console/entities/push';
import { DeviceReader, PERSON_KEY_PREFIX, READER_KEY } from '@console/shared/platform';
import { READER_CHANGE_PLATFORM, ReaderHandover } from './reader-change';

const ANN = 'a'.repeat(32);
const BEN = 'b'.repeat(32);
const DRAFT = `${PERSON_KEY_PREFIX}draft`;

describe('ReaderHandover', () => {
  const platform = { reload: vi.fn(), endEarlierPush: vi.fn() };

  /** One page load over the same storage. */
  async function start(answers: string | null): Promise<ReaderHandover> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: READER_CHANGE_PLATFORM, useValue: platform }] });
    const handover = TestBed.inject(ReaderHandover);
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
    platform.endEarlierPush.mockReset();
    platform.endEarlierPush.mockResolvedValue(true);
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
    expect(platform.endEarlierPush).not.toHaveBeenCalled();
    expect(platform.reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT)).toBe("Ann's");
  });

  it('ends push first, then drops the earlier state, then loads the page once', async () => {
    platform.endEarlierPush.mockImplementation(async () => {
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
    expect(platform.endEarlierPush).toHaveBeenCalledTimes(1);
    expect(platform.reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['says it could not', () => Promise.resolve(false)],
    ['throws, like a chunk that does not load', () => Promise.reject(new Error('chunk'))],
  ])(
    'lets the new person work when ending push %s at every start: one reload, push off, no waiting',
    async (_name, answer) => {
      vi.spyOn(console, 'error').mockReturnValue(undefined);
      platform.endEarlierPush.mockImplementation(answer);
      await start(BEN);
      expect(platform.reload).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(DRAFT)).toBeNull();

      for (let load = 1; load <= 3; load += 1) {
        const handover = await start(BEN);
        expect(platform.endEarlierPush).toHaveBeenCalledTimes(1 + load);
        expect(handover.isStopped()).toBe(false);
        const reader = TestBed.inject(DeviceReader);
        expect(reader.change()).toBeNull();
        expect(reader.storageOf('draft').isOpen()).toBe(true);
        expect(TestBed.inject(PushHold).isHeld()).toBe(true);
      }
      expect(platform.reload).toHaveBeenCalledTimes(1);

      platform.endEarlierPush.mockResolvedValue(true);
      await start(BEN);
      expect(TestBed.inject(PushHold).isHeld()).toBe(false);
      expect(platform.reload).toHaveBeenCalledTimes(1);
    },
  );

  it('only loads again when another tab already handed the browser over', async () => {
    await start(ANN);
    localStorage.setItem(READER_KEY, BEN);
    localStorage.setItem(DRAFT, "Ben's");
    window.dispatchEvent(new StorageEvent('storage', { key: READER_KEY, newValue: BEN }));
    await settle();
    expect(platform.endEarlierPush).not.toHaveBeenCalled();
    expect(platform.reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(DRAFT)).toBe("Ben's");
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

  it('loads a page kept in memory again when the browser moved on, and leaves any other alone', async () => {
    await start(ANN);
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
