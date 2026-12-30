import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { PushApi, subscriptionRequestOf } from './push.api';

/** How long one browser call may take: `unsubscribe()` can stay open although the subscription is already gone. */
export const PUSH_END_STEP_MS = 2_000;
/** How long the api and the read-back may take. */
export const PUSH_END_LIMIT_MS = 4_000;

const NO_ANSWER = Symbol('no answer');

/** The outcome of `work`, or `NO_ANSWER` when it failed or took longer than `ms`. */
async function within<T>(work: () => Promise<T>, ms: number, what: string): Promise<T | typeof NO_ANSWER> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof NO_ANSWER>((resolve) => {
    timer = setTimeout(() => resolve(NO_ANSWER), ms);
  });
  try {
    return await Promise.race([work(), limit]);
  } catch (error: unknown) {
    console.warn(`push: ${what} failed`, error);
    return NO_ANSWER;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ends the push subscription this browser holds from before a change of person, and takes down the notifications it
 * has shown. Always finishes in bounded time, whatever the browser or the network does.
 */
@Injectable({ providedIn: 'root' })
export class EarlierPush {
  private readonly api = inject(PushApi);
  private readonly view = inject(DOCUMENT).defaultView;

  /** True only when the browser itself says it holds no subscription any more. */
  async end(): Promise<boolean> {
    const view = this.view;
    if (view === null || !('serviceWorker' in view.navigator)) {
      return true;
    }
    const registration = await within(
      () => view.navigator.serviceWorker.getRegistration(),
      PUSH_END_LIMIT_MS,
      'reading the service worker',
    );
    if (registration === NO_ANSWER) {
      return false;
    }
    if (registration === undefined) {
      return true;
    }
    const hasEnded = !('pushManager' in registration) || (await this.endSubscription(registration));
    // Last, so one that arrived meanwhile goes too.
    await within(() => this.closeShown(registration), PUSH_END_STEP_MS, 'closing notifications');
    return hasEnded;
  }

  private async endSubscription(registration: ServiceWorkerRegistration): Promise<boolean> {
    const before = await this.subscriptionOf(registration);
    if (before === null) {
      return true;
    }
    if (before !== NO_ANSWER) {
      const request = subscriptionRequestOf(before.toJSON());
      // Two separate ways to end it; neither waits for the other.
      await Promise.all([
        within(() => before.unsubscribe(), PUSH_END_STEP_MS, 'ending the subscription'),
        request === null
          ? undefined
          : within(() => this.api.release(request), PUSH_END_LIMIT_MS, 'releasing the subscription'),
      ]);
      if ((await this.subscriptionOf(registration)) === null) {
        return true;
      }
    }
    // The subscription ends with its service worker. The next start registers it again and reads the outcome.
    await within(() => registration.unregister(), PUSH_END_STEP_MS, 'unregistering the service worker');
    return false;
  }

  private subscriptionOf(
    registration: ServiceWorkerRegistration,
  ): Promise<PushSubscription | null | typeof NO_ANSWER> {
    return within(
      () => registration.pushManager.getSubscription(),
      PUSH_END_LIMIT_MS,
      'reading the subscription',
    );
  }

  private async closeShown(registration: ServiceWorkerRegistration): Promise<void> {
    for (const notification of await registration.getNotifications()) {
      notification.close();
    }
  }
}
