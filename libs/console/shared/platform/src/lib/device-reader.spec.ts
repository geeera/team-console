import { TestBed } from '@angular/core/testing';
import { DeviceReader, personKeyOf, READER_KEY, READER_UNCONFIRMED_KEY } from './device-reader';

const ANN = 'a'.repeat(32);
const BEN = 'b'.repeat(32);
const DRAFT = personKeyOf(ANN, 'draft');

/** A page of this browser; each call is another tab or another start over the same storage. */
const open = (): DeviceReader => TestBed.runInInjectionContext(() => new DeviceReader());

/** What another tab's write looks like here; jsdom only sends it between windows. */
function toldByOtherTab(newValue: string | null, key: string | null = READER_KEY): void {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
}

function answer(reader: DeviceReader, id: string | null): void {
  reader.seen(id, reader.askedAt());
}

describe('DeviceReader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('a new device', () => {
    it('stores nothing until an answer names the reader, then keeps their state', () => {
      const reader = open();
      const draft = reader.storageOf('draft');
      const opened = vi.fn();
      reader.onOpen(opened);

      draft.write('early');
      expect(draft.isOpen()).toBe(false);
      expect(localStorage.length).toBe(0);

      answer(reader, ANN);
      expect(opened).toHaveBeenCalledTimes(1);
      draft.write('kept');
      expect(localStorage.getItem(DRAFT)).toBe('kept');
      expect(localStorage.getItem(READER_KEY)).toBe(ANN);
    });
  });

  describe('the same person', () => {
    beforeEach(() => {
      localStorage.setItem(READER_KEY, ANN);
      localStorage.setItem(DRAFT, 'kept');
    });

    it('is read at once on the next start, and their answers change nothing', () => {
      const reader = open();
      expect(reader.storageOf('draft').read()).toBe('kept');
      answer(reader, ANN);
      answer(reader, ANN);
      expect(reader.change()).toBeNull();
      expect(localStorage.getItem(DRAFT)).toBe('kept');
    });

    it('gets everything back after an expired session, once an answer names them', () => {
      open().unconfirm();

      const next = open();
      const draft = next.storageOf('draft');
      const opened = vi.fn();
      next.onOpen(opened);
      expect(draft.read()).toBeNull();
      draft.write('must not overwrite');

      answer(next, ANN);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(draft.read()).toBe('kept');
      expect(next.change()).toBeNull();
      expect(open().storageOf('draft').read()).toBe('kept');
    });

    it('is not taken for another one by an answer without a readable id, also after an expired session', () => {
      open().unconfirm();
      const reader = open();
      for (const id of [null, '', 'garbled', ANN.toUpperCase(), `${BEN}0`]) {
        answer(reader, id);
      }
      expect(reader.change()).toBeNull();
      expect(localStorage.getItem(DRAFT)).toBe('kept');
      answer(reader, ANN);
      expect(reader.storageOf('draft').read()).toBe('kept');
    });

    it('stays signed in with storage cleared under an open page, and stores again once an answer names them', () => {
      const reader = open();
      localStorage.clear();
      toldByOtherTab(null, null);
      reader.storageOf('draft').write('unnamed');
      expect(localStorage.length).toBe(0);
      answer(reader, ANN);
      reader.storageOf('draft').write('new');
      expect(reader.change()).toBeNull();
      expect(localStorage.getItem(READER_KEY)).toBe(ANN);
      expect(localStorage.getItem(DRAFT)).toBe('new');
    });

    it('may use two tabs at once', () => {
      const [one, two] = [open(), open()];
      answer(one, ANN);
      toldByOtherTab(ANN);
      answer(two, ANN);
      one.storageOf('draft').write('from one');
      expect(two.storageOf('draft').read()).toBe('from one');
      expect([one.change(), two.change()]).toEqual([null, null]);
    });
  });

  it('works in memory where storage is blocked, and never sees another person in that', () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const reader = open();
    answer(reader, ANN);
    answer(reader, ANN);
    expect(reader.change()).toBeNull();
    expect(reader.storageOf('draft').read()).toBeNull();
    expect(() => reader.storageOf('draft').write('x')).not.toThrow();
  });

  describe('another person', () => {
    beforeEach(() => {
      localStorage.setItem(READER_KEY, ANN);
      localStorage.setItem(DRAFT, "Ann's");
      localStorage.setItem('tc.lang.v1', 'en');
    });

    it('stops all reading and writing at once, and a page closed half-way opens on nobody’s state', () => {
      const reader = open();
      const draft = reader.storageOf('draft');
      answer(reader, BEN);

      expect(reader.change()).toEqual({ from: ANN, to: BEN, isAnswered: true });
      expect(draft.read()).toBeNull();
      draft.write('late');
      expect(localStorage.getItem(DRAFT)).toBe("Ann's");

      expect(open().storageOf('draft').read()).toBeNull();
    });

    it('is recognised after an expired session, and the earlier state is never read', () => {
      open().unconfirm();
      const reader = open();
      answer(reader, BEN);
      expect(reader.change()).toEqual({ from: ANN, to: BEN, isAnswered: true });
      expect(reader.storageOf('draft').read()).toBeNull();
    });

    it('is not seen in an answer asked for before the page knew its reader, or before the session ended', () => {
      localStorage.clear();
      const fresh = open();
      const early = fresh.askedAt();
      answer(fresh, ANN);
      fresh.seen(BEN, early);
      expect(fresh.change()).toBeNull();

      const late = fresh.askedAt();
      fresh.unconfirm();
      fresh.seen(ANN, late);
      expect(fresh.storageOf('draft').isOpen()).toBe(false);
    });

    it('makes an open tab stop when another tab handed the browser over, and its state is left alone', () => {
      const [one, two] = [open(), open()];
      answer(one, BEN);
      localStorage.setItem(READER_KEY, BEN);
      localStorage.removeItem(READER_UNCONFIRMED_KEY);

      // Even before the browser tells this tab.
      two.storageOf('draft').write("Ann's again");
      expect(two.storageOf('draft').read()).toBeNull();
      toldByOtherTab(BEN);
      expect(two.change()).toEqual({ from: ANN, to: BEN, isAnswered: false });
      expect(localStorage.getItem(DRAFT)).toBe("Ann's");
      expect(localStorage.getItem(READER_UNCONFIRMED_KEY)).toBeNull();
    });

    it('never reads what a tab of the earlier one wrote too late', () => {
      localStorage.setItem(READER_KEY, BEN);
      const reader = open();
      answer(reader, BEN);
      expect(reader.storageOf('draft').isOpen()).toBe(true);
      expect(reader.storageOf('draft').read()).toBeNull();
    });

    it('is not found by comparing with what another tab stored: this page only stops and loads again', () => {
      const reader = open();
      localStorage.setItem(READER_KEY, BEN);
      answer(reader, ANN);
      expect(reader.change()).toEqual({ from: ANN, to: BEN, isAnswered: false });
      expect(localStorage.getItem(READER_KEY)).toBe(BEN);
      expect(localStorage.getItem(READER_UNCONFIRMED_KEY)).toBeNull();
    });
  });

  it('calls a page outdated once the browser moved on without it', () => {
    localStorage.setItem(READER_KEY, ANN);
    const reader = open();
    expect(reader.isOutdated()).toBe(false);
    localStorage.setItem(READER_UNCONFIRMED_KEY, '1');
    expect(reader.isOutdated()).toBe(true);
    localStorage.removeItem(READER_UNCONFIRMED_KEY);
    localStorage.setItem(READER_KEY, BEN);
    expect(reader.isOutdated()).toBe(true);
  });
});
