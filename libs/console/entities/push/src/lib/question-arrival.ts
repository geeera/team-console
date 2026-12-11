import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, Router, type ActivatedRouteSnapshot } from '@angular/router';
import { filter, map } from 'rxjs';
import { questionNumberOf, RECOMMENDED_SEGMENT } from './push-target';

/** One arrival at `/p/{slug}/questions#n`; `id` tells two taps on the same item apart. */
export interface QuestionArrival {
  readonly number: number;
  readonly id: number;
  /**
   * #1323: arrived by the push button «Как рекомендовано» (`/p/{slug}/questions/recommended#n`): the screen re-reads
   * the item and opens the confirmation of the recommended answer. Nothing is written until «Подтвердить».
   */
  readonly recommended: boolean;
}

let nextArrivalId = 0;

/** Marks the navigation that rewrites `…/questions/recommended#n` to `…/questions#n`: it is no new arrival. */
const ARRIVAL_REWRITE = Symbol('question-arrival-rewrite');

/** Whether the questions route was reached by its recommended form, `questions/recommended` (#1323). */
export function isRecommendedArrivalRoute(snapshot: ActivatedRouteSnapshot): boolean {
  const segments = snapshot.url;
  return segments.length === 2 && segments[1]?.path === RECOMMENDED_SEGMENT;
}

/**
 * Replaces `/p/{slug}/questions/recommended#n` in the history with `/p/{slug}/questions#n` (#1323), so a reload or
 * back never opens the confirmation again; without a number, with the plain list. The questions screen stays as it
 * is: the rewrite is no arrival.
 */
export async function rewriteRecommendedArrival(
  router: Router,
  slug: string,
  number: number | null,
): Promise<boolean> {
  return router.navigate(['/p', slug, 'questions'], {
    ...(number === null ? {} : { fragment: String(number) }),
    replaceUrl: true,
    info: ARRIVAL_REWRITE,
  });
}

/**
 * The item a notification tap (or a typed `#n`) asks the questions screen to show, per finished navigation: the
 * same URL tapped again is a new arrival. The fragment counts only as digits; anything else is no arrival.
 * Call in an injection context of a component under the questions route.
 */
export function injectQuestionArrival(): Signal<QuestionArrival | null> {
  const router = inject(Router);
  const route = inject(ActivatedRoute);
  const arrivalOf = (): QuestionArrival | null => {
    const number = questionNumberOf(route.snapshot.fragment);
    return number === null
      ? null
      : { number, id: ++nextArrivalId, recommended: isRecommendedArrivalRoute(route.snapshot) };
  };
  // The component is created inside a navigation; that navigation's end is its first reading.
  const initial = router.currentNavigation() === null ? arrivalOf() : null;
  return toSignal(
    router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      filter(() => router.lastSuccessfulNavigation()?.extras.info !== ARRIVAL_REWRITE),
      map(() => arrivalOf()),
    ),
    { initialValue: initial },
  );
}
