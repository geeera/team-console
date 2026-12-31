import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { queuedJobFixture, RUN_NOW_KINDS } from '@console/entities/job';
import { provideConsoleI18n } from '@console/shared/i18n';
import { pickSelectOption, selectOptionsOf } from '@console/shared/ui/testing';
import { problemTypeOf, type JobDto, type JobKind } from '@shared/contracts';
import { RunNow, type RunNowWait } from './run-now';

const JOBS = '/api/v1/projects/team-console/jobs';

@Component({
  imports: [RunNow],
  template: `<tc-run-now
    [slug]="slug()"
    [waiting]="waiting()"
    [offReason]="off()"
    [refusedKinds]="refusedKinds()"
    (refusedByStop)="refused = refused + 1"
    (enqueued)="queued.push($event)"
  />`,
})
class Host {
  readonly slug = signal('team-console');
  readonly waiting = signal<RunNowWait | null>(null);
  readonly off = signal<string | null>(null);
  readonly refusedKinds = signal<readonly JobKind[]>([]);
  readonly queued: JobDto[] = [];
  refused = 0;
}

describe('RunNow', () => {
  function setup() {
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n()],
    });
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const select = root.querySelector('[data-testid="run-now-kind"]') as HTMLButtonElement;
    const submit = root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement;
    return { fixture, root, select, submit, http: TestBed.inject(HttpTestingController) };
  }

  async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
    for (let index = 0; index < 3; index += 1) {
      await new Promise((done) => setTimeout(done, 0));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  }

  it('offers the Run now kinds under a labelled picker', async () => {
    const { root, select } = setup();
    const options = await selectOptionsOf(select);
    expect(options.map((option) => option.value)).toEqual([...RUN_NOW_KINDS]);
    expect(options[1]?.label).toBe('Слот разработки');
    const label = root.querySelector(`label[for="${select.id}"]`);
    expect(label?.textContent).toContain('Что запустить');
  });

  it('queues the chosen kind, waits while the request is out, and emits the job', async () => {
    const { fixture, root, select, submit, http } = setup();
    await pickSelectOption(select, 'slot-qa');
    submit.click();
    fixture.detectChanges();

    const request = http.expectOne(JOBS);
    expect(request.request.body).toEqual({ kind: 'slot-qa' });
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect(select.disabled).toBe(true);
    // A second press while waiting sends nothing.
    submit.click();
    http.expectNone(JOBS);

    const job = queuedJobFixture({ kind: 'slot-qa' });
    request.flush(job, { status: 201, statusText: 'Created' });
    await settle(fixture);
    expect(submit.disabled).toBe(false);
    expect(fixture.componentInstance.queued).toEqual([job]);
    const outcome = root.querySelector('[data-testid="run-now-outcome"]') as HTMLElement;
    expect(outcome.getAttribute('role')).toBe('status');
    expect(outcome.textContent).toContain('Слот QA: поставлено в очередь.');
  });

  it.each([
    [403, 'owner-only', 'forbidden', 'Запускать задачи может только владелец аккаунта'],
    [404, 'project-not-found', 'not-found', 'Проект не найден'],
    [409, 'job-exists', 'exists', 'уже в очереди или выполняется'],
    [
      409,
      'tracker-not-cut-over',
      'not-cut-over',
      'Задачу этого вида отсюда не запустить, пока проект ведёт задачи в GitHub Issues',
    ],
    [409, 'kind-not-run', 'kind-not-run', 'Установленный раннер пока не выполняет задачи этого вида'],
    [422, 'job-invalid', 'invalid', 'Консоль не приняла запрос'],
    [429, 'rate-limited', 'rate-limited', 'Слишком много запросов'],
    [500, 'internal', 'error', 'Что-то пошло не так'],
  ])('says why a %s %s was refused and emits nothing', async (status, type, kind, words) => {
    const { fixture, root, submit, http } = setup();
    submit.click();
    http
      .expectOne(JOBS)
      .flush(
        { type: problemTypeOf(type), title: 'x', status },
        { status, statusText: 'x', headers: { 'Content-Type': 'application/problem+json' } },
      );
    await settle(fixture);
    const error = root.querySelector('[data-testid="run-now-error"]') as HTMLElement;
    expect(error.dataset['kind']).toBe(kind);
    expect(error.textContent).toContain(words);
    expect(root.querySelector('[data-testid="run-now-queued"]')).toBeNull();
    expect(fixture.componentInstance.queued).toEqual([]);
    expect(submit.disabled).toBe(false);
  });

  it('holds back only the kind the connected runner does not run, with what to do (#1734)', async () => {
    const { fixture, root, select, submit, http } = setup();
    fixture.componentInstance.refusedKinds.set(['slot-qa']);
    await pickSelectOption(select, 'slot-qa');
    fixture.detectChanges();
    submit.click();
    http.expectNone(JOBS);
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(root.textContent).toContain('Установленный раннер пока не выполняет задачи этого вида');
    const link = () => root.querySelector('[data-testid="run-now-open-runners"]');
    expect(link()?.getAttribute('href')).toBe('/settings/runners');

    await pickSelectOption(select, 'slot-dev');
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Установленный раннер пока не выполняет');
    expect(link()).toBeNull();
    submit.click();
    expect(http.expectOne(JOBS).request.body).toEqual({ kind: 'slot-dev' });
  });

  // #775: review and chat start elsewhere; the hint describes the picker.
  it('links the hint about review and PM chat to the picker', () => {
    const { root, select } = setup();
    const hintId = select.getAttribute('aria-describedby') ?? '';
    expect(hintId).not.toBe('');
    expect(root.querySelector(`[id="${hintId}"]`)?.textContent).toContain(
      'Ревью и чат с PM запускаются со своих мест',
    );
  });

  it('says the job waits for the team when its pause holds (#810)', async () => {
    const { fixture, root, submit, http } = setup();
    fixture.componentInstance.waiting.set('team');
    fixture.detectChanges();
    expect(submit.disabled).toBe(false);
    submit.click();
    http.expectOne(JOBS).flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-queued"]')?.textContent).toContain(
      'Слот PM: в очереди. Начнётся, когда пауза команды будет снята.',
    );
  });

  it('says the job waits for the runner when none can take it now, and never disables Run for that', async () => {
    const { fixture, root, submit, http } = setup();
    fixture.componentInstance.waiting.set('runner');
    fixture.detectChanges();
    expect(submit.disabled).toBe(false);
    submit.click();
    http.expectOne(JOBS).flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-queued"]')?.textContent).toContain(
      'Слот PM: в очереди. Начнётся, когда раннер вернётся.',
    );
  });

  it('takes focus on the kind picker', () => {
    const { fixture, root, select } = setup();
    document.body.appendChild(root);
    fixture.debugElement.query((node) => node.componentInstance instanceof RunNow).componentInstance.focus();
    expect(document.activeElement).toBe(select);
    root.remove();
  });

  it('says when there is no network', async () => {
    const { fixture, root, submit, http } = setup();
    submit.click();
    http.expectOne(JOBS).error(new ProgressEvent('error'), { status: 0 });
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-error"]')?.textContent).toContain('Нет сети');
  });

  // #1559: "Stop everything".
  it('off, stays focusable, says why and sends nothing', async () => {
    const { fixture, root, submit, http } = setup();
    fixture.componentInstance.off.set('stop.off.owner');
    await settle(fixture);
    expect(submit.disabled).toBe(false);
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    const reason = root.querySelector(`#${submit.getAttribute('aria-describedby') ?? 'none'}`);
    expect(reason?.textContent?.trim()).toContain('Работа остановлена. Сначала возобновите её.');
    submit.click();
    http.expectNone(JOBS);
  });

  it('refused because work is stopped, says so and tells the host', async () => {
    const { fixture, root, submit, http } = setup();
    submit.click();
    http
      .expectOne(JOBS)
      .flush(
        { type: problemTypeOf('account-stopped'), title: 'Conflict', status: 409 },
        { status: 409, statusText: 'Conflict' },
      );
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-error"]')?.textContent).toContain('Работа остановлена');
    expect(fixture.componentInstance.refused).toBe(1);

    // The host has read the stop: the reason says the same, so the refusal goes, for good.
    fixture.componentInstance.off.set('stop.off.owner');
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-error"]')).toBeNull();
    fixture.componentInstance.off.set(null);
    await settle(fixture);
    expect(root.querySelector('[data-testid="run-now-error"]')).toBeNull();
  });
});
