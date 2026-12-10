import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { PushTaps, tappedUrlOf } from './push-taps';

@Component({ template: '' })
class Blank {}

function click(url: unknown) {
  return {
    action: '',
    notification: {
      title: 'storify · your answer is needed',
      data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url } } },
    },
  };
}

/** A click on the «Как рекомендовано» button (#1323): ngsw reports the action and the whole notification. */
function buttonClick(action: string, recommended: unknown, url = '/p/storify/questions#42') {
  return {
    action,
    notification: {
      title: 'storify · your decision is needed',
      actions: [{ action: 'recommended', title: 'As recommended' }],
      data: {
        onActionClick: {
          default: { operation: 'navigateLastFocusedOrOpen', url },
          recommended: { operation: 'navigateLastFocusedOrOpen', url: recommended },
        },
      },
    },
  };
}

describe('PushTaps', () => {
  let clicks: Subject<unknown>;
  let router: Router;
  let stop: () => void;

  beforeEach(async () => {
    clicks = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'needs-you', component: Blank },
          { path: 'notices', component: Blank },
          { path: 'settings', component: Blank },
          { path: 'p/:slug/questions', component: Blank },
          { path: 'p/:slug/questions/recommended', component: Blank },
          { path: 'p/:slug/chat', component: Blank },
        ]),
        { provide: SwPush, useValue: { isEnabled: true, notificationClicks: clicks } },
      ],
    });
    router = TestBed.inject(Router);
    await router.navigateByUrl('/settings');
    stop = TestBed.inject(PushTaps).start();
  });

  afterEach(() => stop());

  it('opens the tapped question in its project', async () => {
    clicks.next(click('/p/storify/questions#42'));
    await vi.waitFor(() => expect(router.url).toBe('/p/storify/questions#42'));
  });

  it('opens Needs you for the test notification', async () => {
    clicks.next(click('/needs-you'));
    await vi.waitFor(() => expect(router.url).toBe('/needs-you'));
  });

  it('opens the notice list for an account notice (#793)', async () => {
    clicks.next(click('/notices'));
    await vi.waitFor(() => expect(router.url).toBe('/notices'));
  });

  it('opens the project chat for a PM reply (#17)', async () => {
    clicks.next(click('/p/storify/chat'));
    await vi.waitFor(() => expect(router.url).toBe('/p/storify/chat'));
  });

  it('opens the push button’s form for the «Как рекомендовано» button (#1323)', async () => {
    clicks.next(buttonClick('recommended', '/p/storify/questions/recommended#42'));
    await vi.waitFor(() => expect(router.url).toBe('/p/storify/questions/recommended#42'));
  });

  it('a tap on the body of a notification with the button opens the card, not the confirmation', async () => {
    clicks.next(buttonClick('', '/p/storify/questions/recommended#42'));
    await vi.waitFor(() => expect(router.url).toBe('/p/storify/questions#42'));
  });

  it('ignores a target that is not one of the Worker’s', async () => {
    const navigate = vi.spyOn(router, 'navigateByUrl');
    clicks.next(click('https://evil.example/needs-you'));
    clicks.next(click('/p/storify/questions#<img>'));
    clicks.next({ action: '', notification: { title: 'no data' } });
    await Promise.resolve();
    expect(navigate).not.toHaveBeenCalled();
    expect(router.url).toBe('/settings');
  });
});

describe('tappedUrlOf for the push button (#1323)', () => {
  it('reads the recommended entry for the recommended action, the default one for a tap', () => {
    const url = '/p/storify/questions/recommended#42';
    expect(tappedUrlOf(buttonClick('recommended', url))).toBe(url);
    expect(tappedUrlOf(buttonClick('', url))).toBe('/p/storify/questions#42');
  });

  it('reads nothing for any other action, even one with an entry', () => {
    const other = buttonClick('approve', '/p/storify/questions/recommended#42');
    const forged = {
      ...other,
      notification: {
        ...other.notification,
        data: { onActionClick: { approve: { operation: 'sendRequest', url: '/api/v1/answer' } } },
      },
    };
    expect(tappedUrlOf(other)).toBeUndefined();
    expect(tappedUrlOf(forged)).toBeUndefined();
    expect(tappedUrlOf(buttonClick('default', '/needs-you'))).toBeUndefined();
  });

  it('reads nothing when the recommended entry is missing', () => {
    const click = buttonClick('recommended', undefined);
    expect(tappedUrlOf(click)).toBeUndefined();
  });
});

describe('tappedUrlOf', () => {
  it('reads the default action’s url and nothing else', () => {
    expect(tappedUrlOf(click('/needs-you'))).toBe('/needs-you');
    expect(tappedUrlOf({ notification: { data: { url: '/needs-you' } } })).toBeUndefined();
    expect(tappedUrlOf(null)).toBeUndefined();
  });
});
