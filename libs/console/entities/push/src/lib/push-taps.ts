import { inject, Injectable } from '@angular/core';
import { Router, type UrlTree } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { pushTargetOf, RECOMMENDED_SEGMENT, type PushTarget } from './push-target';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The url ngsw opened for an ngsw `NOTIFICATION_CLICK`: `onActionClick.default` for a tap on the notification, and
 * `onActionClick.recommended` for the «Как рекомендовано» button (#1323), the one action a notification has. Any other
 * action is undefined, so it opens nothing.
 */
export function tappedUrlOf(click: unknown): unknown {
  const tapped = isRecord(click) ? click['action'] : undefined;
  const entry =
    tapped === undefined || tapped === '' ? 'default' : tapped === RECOMMENDED_SEGMENT ? tapped : null;
  const notification = isRecord(click) ? click['notification'] : undefined;
  const data = isRecord(notification) ? notification['data'] : undefined;
  const onActionClick = isRecord(data) ? data['onActionClick'] : undefined;
  const action = entry !== null && isRecord(onActionClick) ? onActionClick[entry] : undefined;
  return isRecord(action) ? action['url'] : undefined;
}

/**
 * A tapped notification opens its target (#36). ngsw already navigates on a tap (`navigateLastFocusedOrOpen`); this
 * also routes inside an app that is already open, so the tap works without a reload. Only the targets
 * `pushTargetOf` accepts are followed, and the route is rebuilt from their checked parts, never from the raw string.
 */
@Injectable({ providedIn: 'root' })
export class PushTaps {
  private readonly router = inject(Router);
  private readonly swPush = inject(SwPush, { optional: true });

  start(): () => void {
    if (this.swPush === null || !this.swPush.isEnabled) {
      return () => undefined;
    }
    const subscription = this.swPush.notificationClicks.subscribe((click) => {
      const target = pushTargetOf(tappedUrlOf(click));
      if (target !== null) {
        void this.open(target);
      }
    });
    return () => subscription.unsubscribe();
  }

  /** `true` once the router shows the target; a tap on the screen already open just marks it again. */
  async open(target: PushTarget): Promise<boolean> {
    const tree = this.treeOf(target);
    return this.router.navigateByUrl(tree, { onSameUrlNavigation: 'reload' });
  }

  private treeOf(target: PushTarget): UrlTree {
    if (target.kind === 'needs-you') {
      return this.router.createUrlTree(['/needs-you']);
    }
    if (target.kind === 'notices') {
      return this.router.createUrlTree(['/notices']);
    }
    if (target.kind === 'chat') {
      return this.router.createUrlTree(['/p', target.slug, 'chat']);
    }
    if (target.kind === 'question-recommended') {
      return this.router.createUrlTree(['/p', target.slug, 'questions', RECOMMENDED_SEGMENT], {
        fragment: String(target.number),
      });
    }
    return this.router.createUrlTree(['/p', target.slug, 'questions'], { fragment: String(target.number) });
  }
}
