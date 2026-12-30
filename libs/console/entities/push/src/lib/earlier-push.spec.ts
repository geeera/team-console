import { TestBed } from '@angular/core/testing';
import { EarlierPush, PUSH_END_LIMIT_MS, PUSH_END_STEP_MS } from './earlier-push';
import { PushApi } from './push.api';

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
const KEYS = { p256dh: 'BPkey', auth: 'authsecret' };
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';

describe('EarlierPush', () => {
  let held: boolean;
  let calls: string[];
  let warn: ReturnType<typeof vi.spyOn>;
  const notification = { close: vi.fn(() => void calls.push('close')) };

  const subscription = {
    unsubscribe: vi.fn(),
    toJSON: () => ({ endpoint: ENDPOINT, expirationTime: null, keys: KEYS }),
  };
  const registration = {
    pushManager: { getSubscription: vi.fn() },
    unregister: vi.fn(),
    getNotifications: vi.fn(),
  };
  const getRegistration = vi.fn();
  const release = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    held = true;
    calls = [];
    warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
    subscription.unsubscribe.mockImplementation(async () => {
      calls.push('unsubscribe');
      held = false;
      return true;
    });
    release.mockImplementation(async () => void calls.push('release'));
    registration.pushManager.getSubscription.mockImplementation(async () => (held ? subscription : null));
    registration.unregister.mockImplementation(async () => {
      calls.push('unregister');
      return true;
    });
    registration.getNotifications.mockResolvedValue([notification]);
    getRegistration.mockResolvedValue(registration);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistration } });
    TestBed.configureTestingModule({ providers: [{ provide: PushApi, useValue: { release } }] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  /** Runs to the end; the time limits are what would otherwise be waited for. */
  async function end(): Promise<boolean> {
    const done = TestBed.inject(EarlierPush).end();
    await vi.advanceTimersByTimeAsync(5 * PUSH_END_LIMIT_MS);
    return done;
  }

  it('ends the subscription in the browser and at the api, then takes down what was shown', async () => {
    await expect(end()).resolves.toBe(true);
    expect(calls).toEqual(['unsubscribe', 'release', 'close']);
    expect(release).toHaveBeenCalledWith({ endpoint: ENDPOINT, expirationTime: null, keys: KEYS });
  });

  it('believes the browser’s own answer, not the call: a hanging unsubscribe that ended it is enough', async () => {
    subscription.unsubscribe.mockImplementation(() => {
      held = false;
      return never();
    });
    await expect(end()).resolves.toBe(true);
    expect(registration.unregister).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', () => Promise.reject(new Error('offline'))],
    ['never answered', () => never()],
  ])('needs no api: a release that is %s changes nothing', async (_name, answer) => {
    release.mockImplementation(answer);
    await expect(end()).resolves.toBe(true);
    expect(notification.close).toHaveBeenCalled();
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('push service'))],
    ['hangs', () => never()],
    ['says yes and keeps it', () => Promise.resolve(true)],
  ])(
    'unregisters the service worker when unsubscribe %s, and leaves the outcome to the next start',
    async (_name, answer) => {
      subscription.unsubscribe.mockImplementation(answer);
      await expect(end()).resolves.toBe(false);
      expect(calls).toEqual(['release', 'unregister', 'close']);
    },
  );

  it.each([
    ['rejects', () => Promise.reject(new Error('no answer'))],
    ['hangs', () => never()],
  ])('never takes "no answer" for "none": reading the subscription %s', async (_name, answer) => {
    registration.pushManager.getSubscription.mockImplementation(answer);
    await expect(end()).resolves.toBe(false);
    expect(calls).toEqual(['unregister', 'close']);
  });

  it('finishes in bounded time with every way failing', async () => {
    subscription.unsubscribe.mockImplementation(() => never());
    release.mockImplementation(() => never());
    registration.unregister.mockImplementation(() => never());
    registration.getNotifications.mockImplementation(() => never());
    const settled = vi.fn();
    const done = TestBed.inject(EarlierPush).end().then(settled);
    await vi.advanceTimersByTimeAsync(PUSH_END_LIMIT_MS + 2 * PUSH_END_STEP_MS);
    await done;
    expect(settled).toHaveBeenCalledWith(false);
  });

  it('has nothing to end without a subscription, but still takes down what was shown', async () => {
    held = false;
    await expect(end()).resolves.toBe(true);
    expect(calls).toEqual(['close']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('has nothing to end without a service worker or its push, and does not guess when the browser is silent', async () => {
    getRegistration.mockResolvedValue(undefined);
    await expect(end()).resolves.toBe(true);
    getRegistration.mockResolvedValue({ getNotifications: async () => [] });
    await expect(end()).resolves.toBe(true);
    getRegistration.mockImplementation(() => never());
    await expect(end()).resolves.toBe(false);
    vi.stubGlobal('navigator', {});
    await expect(end()).resolves.toBe(true);
  });
});
