import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type UrlSegment } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { injectQuestionArrival, rewriteRecommendedArrival, type QuestionArrival } from './question-arrival';

@Component({ template: '' })
class QuestionsScreen {
  private readonly arrival = injectQuestionArrival();

  read(): QuestionArrival | null {
    return this.arrival();
  }
}

// One route for both forms, as the project space has it, so the screen stays across the rewrite.
function questions(segments: UrlSegment[]) {
  const [first, second] = segments;
  if (first?.path !== 'questions') {
    return null;
  }
  if (segments.length === 1) {
    return { consumed: [first] };
  }
  return segments.length === 2 && second?.path === 'recommended' ? { consumed: segments } : null;
}

describe('injectQuestionArrival (#1323: the push button’s form)', () => {
  let harness: RouterTestingHarness;
  let router: Router;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'p/:slug', children: [{ matcher: questions, component: QuestionsScreen }] }]),
      ],
    });
    harness = await RouterTestingHarness.create();
    router = TestBed.inject(Router);
  });

  async function arrivalAfter(
    url: string,
  ): Promise<{ screen: QuestionsScreen; arrival: QuestionArrival | null }> {
    const screen = await harness.navigateByUrl(url, QuestionsScreen);
    harness.detectChanges();
    return { screen, arrival: screen.read() };
  }

  it('reads a tap as a plain arrival and the button’s form as a recommended one', async () => {
    expect((await arrivalAfter('/p/storify/questions#42')).arrival).toMatchObject({
      number: 42,
      recommended: false,
    });
    expect((await arrivalAfter('/p/storify/questions/recommended#42')).arrival).toMatchObject({
      number: 42,
      recommended: true,
    });
  });

  it('rewrites the button’s form to the plain one in place: the same screen, no new arrival', async () => {
    const { screen, arrival } = await arrivalAfter('/p/storify/questions/recommended#7');
    expect(arrival).toMatchObject({ number: 7, recommended: true });

    await expect(rewriteRecommendedArrival(router, 'storify', 7)).resolves.toBe(true);
    harness.detectChanges();

    expect(router.url).toBe('/p/storify/questions#7');
    expect(harness.routeDebugElement?.componentInstance).toBe(screen);
    expect(screen.read()).toBe(arrival);
  });

  it('a later tap after the rewrite is a new arrival again', async () => {
    const { screen, arrival } = await arrivalAfter('/p/storify/questions/recommended#7');
    await rewriteRecommendedArrival(router, 'storify', 7);
    await router.navigateByUrl('/p/storify/questions#8');
    harness.detectChanges();

    expect(screen.read()).not.toBe(arrival);
    expect(screen.read()).toMatchObject({ number: 8, recommended: false });
  });

  it('without a number the rewrite opens the plain list', async () => {
    await arrivalAfter('/p/storify/questions/recommended');
    await rewriteRecommendedArrival(router, 'storify', null);
    expect(router.url).toBe('/p/storify/questions');
  });
});
