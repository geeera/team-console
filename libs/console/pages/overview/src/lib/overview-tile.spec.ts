import { ApplicationInitStatus, Component, signal, type ComponentRef } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { OverviewProject } from '@console/entities/project';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { STAGGER_MAX_INDEX } from '@console/shared/ui';
import { firstValueFrom } from 'rxjs';
import { ACTIONS_WIDTH, OverviewTile } from './overview-tile';

const NOW = new Date(2026, 9, 13, 10, 0, 0).getTime();

const project = (dueOn: string | null): Extract<OverviewProject, { kind: 'read' }> => ({
  kind: 'read',
  slug: 'alpha',
  name: 'Alpha',
  team: 'running',
  sprint: dueOn === null ? null : { number: 3, title: 'Sprint 03', dueOn, planned: 8, shipped: 3 },
  needsYou: [],
  setup: false,
  setupUrl: null,
  snooze: { snoozed: false },
  goal: null,
});

describe('OverviewTile demo countdown (#359)', () => {
  let fixture: ComponentFixture<OverviewTile>;
  let ref: ComponentRef<OverviewTile>;

  async function render(row: OverviewProject, index = 0): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(OverviewTile);
    ref = fixture.componentRef;
    ref.setInput('project', row);
    ref.setInput('now', NOW);
    ref.setInput('index', index);
    await fixture.whenStable();
  }

  const countdown = (): HTMLElement | null =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-testid="countdown"]');

  it('says how many days are left, in the right plural form', async () => {
    await render(project('2026-10-16'));
    expect(countdown()?.textContent?.trim()).toBe('До демо 3 дня');
    expect(countdown()?.classList.contains('ov__countdown--today')).toBe(false);

    ref.setInput('project', project('2026-10-14'));
    await fixture.whenStable();
    expect(countdown()?.textContent?.trim()).toBe('До демо 1 день');

    ref.setInput('project', project('2026-10-18'));
    await fixture.whenStable();
    expect(countdown()?.textContent?.trim()).toBe('До демо 5 дней');
  });

  it('on the demo day reads «Сегодня демо» in the accent', async () => {
    await render(project('2026-10-13'));
    expect(countdown()?.textContent?.trim()).toBe('Сегодня демо');
    expect(countdown()?.classList.contains('ov__countdown--today')).toBe(true);
  });

  it('follows the language', async () => {
    await render(project('2026-10-16'));
    // English is a lazy chunk (#123): loaded before the switch.
    await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
    TestBed.inject(TranslocoService).setActiveLang('en');
    await fixture.whenStable();
    expect(countdown()?.textContent?.trim()).toBe('3 days to the demo');
  });

  it('shows nothing once the demo has passed, or without a sprint', async () => {
    await render(project('2026-10-12'));
    expect(countdown()).toBeNull();

    ref.setInput('project', project(null));
    await fixture.whenStable();
    expect(countdown()).toBeNull();
  });

  it('fills the meter from empty on first show, one more `--stagger` step for each next card, held at the shared cap', async () => {
    await render(project('2026-10-16'), 2);
    const meter = (fixture.nativeElement as HTMLElement).querySelector('tc-meter') as HTMLElement;
    expect(meter.querySelector('.tc-meter__fill--appear')).not.toBeNull();
    // The delay itself (`--i` x the #506 `--stagger` token) is computed in CSS; the e2e suite checks the result.
    expect(meter.style.getPropertyValue('--i')).toBe('2');

    ref.setInput('index', 30);
    await fixture.whenStable();
    expect(meter.style.getPropertyValue('--i')).toBe(String(STAGGER_MAX_INDEX));
  });
});

describe('OverviewTile «До цели» line (#1324 §2.2)', () => {
  async function render(row: OverviewProject): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(OverviewTile);
    fixture.componentRef.setInput('project', row);
    fixture.componentRef.setInput('now', NOW);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it.each([
    [{ inTheWay: 3, complete: true }, 'До цели · мешает: 3'],
    [{ inTheWay: 0, complete: true }, 'До цели · ничего не мешает'],
    [{ inTheWay: 3, complete: false }, 'До цели · мешает: не меньше 3'],
    [{ inTheWay: 0, complete: false }, 'До цели · прочитано не всё'],
    [null, 'До цели'],
  ] as const)('reads %j as «%s», its own link to the goal outside the board link', async (goal, text) => {
    const root = await render({ ...project('2026-10-16'), goal });
    const line = root.querySelector<HTMLAnchorElement>('[data-testid="overview-goal"]');
    expect(line?.textContent?.trim()).toBe(text);
    expect(line?.getAttribute('href')).toBe('/p/alpha/goal');
    expect(line?.getAttribute('aria-label')).toBe(`Alpha: ${text}. Открыть «До цели»`);
    expect(line?.closest('[data-testid="overview-row"]')).toBeNull();
    expect(root.querySelector('[data-testid="overview-row"]')?.getAttribute('href')).toBe('/p/alpha/board');
  });

  it('has no line for a project that could not be read', async () => {
    const root = await render({ kind: 'failed', slug: 'b', name: 'B', problem: 'github-rate-limit' });
    expect(root.querySelector('[data-testid="overview-goal"]')).toBeNull();
  });
});

describe('OverviewTile «Нужна настройка» opens the owner checklist, outside the board link (#1547 P1-4, amended #1591/#1592)', () => {
  async function render(row: OverviewProject): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(OverviewTile);
    fixture.componentRef.setInput('project', row);
    fixture.componentRef.setInput('now', NOW);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('links straight to the checklist setupUrl names, external-link treatment included, never the board', async () => {
    const root = await render({
      ...project('2026-10-16'),
      setup: true,
      setupUrl: 'https://github.com/geeera/team-console/blob/HEAD/.product-team/owner-checklist.md',
      goal: { inTheWay: 3, complete: true },
    });
    const link = root.querySelector<HTMLAnchorElement>('[data-testid="overview-setup"]');
    expect(link?.getAttribute('href')).toBe(
      'https://github.com/geeera/team-console/blob/HEAD/.product-team/owner-checklist.md',
    );
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    // The visible text and the sr-only "opens on GitHub" suffix need a real space between them, or a screen
    // reader runs the words together (REVIEW on #1591): «Открыть настройку проекта (откроется на GitHub)».
    expect(link?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Открыть настройку проекта (откроется на GitHub)',
    );
    expect(link?.closest('[data-testid="overview-row"]')).toBeNull();
    // An empty `team.reviewer_logins` still runs the team: the goal line is unchanged and independent of setup.
    expect(root.querySelector('[data-testid="overview-goal"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="overview-row"]')?.getAttribute('href')).toBe('/p/alpha/board');
  });

  it('is plain text with no link once setupUrl is missing or is not a page on github.com', async () => {
    const root = await render({
      ...project('2026-10-16'),
      setup: true,
      setupUrl: null,
    });
    const row = root.querySelector('[data-testid="overview-setup"]');
    expect(row?.tagName).toBe('SPAN');
    expect(row?.textContent?.trim()).toBe('Открыть настройку проекта');

    TestBed.resetTestingModule();
    const spoofed = await render({
      ...project('2026-10-16'),
      setup: true,
      setupUrl: 'https://evil.example/.product-team/owner-checklist.md',
    });
    expect(spoofed.querySelector('[data-testid="overview-setup"]')?.tagName).toBe('SPAN');
  });

  it('shares one row with the goal line when both apply, so every card keeps at most one trailing row (#1591/#1596 visual-consistency)', async () => {
    const root = await render({
      ...project('2026-10-16'),
      setup: true,
      setupUrl: 'https://github.com/geeera/team-console/blob/HEAD/.product-team/owner-checklist.md',
      goal: { inTheWay: 3, complete: true },
    });
    const rows = root.querySelectorAll('.ov-goal');
    expect(rows.length, 'one shared row, never two stacked ones').toBe(1);
    expect(rows[0]?.classList.contains('ov-goal--split')).toBe(true);
    expect(rows[0]?.querySelector('[data-testid="overview-setup"]')).not.toBeNull();
    expect(rows[0]?.querySelector('[data-testid="overview-goal"]')).not.toBeNull();
  });

  it('shows no setup row once setup is done', async () => {
    const root = await render({
      ...project('2026-10-16'),
      setup: false,
      goal: { inTheWay: 0, complete: true },
    });
    expect(root.querySelector('[data-testid="overview-setup"]')).toBeNull();
    expect(root.querySelector('[data-testid="overview-goal"]')).not.toBeNull();
    expect(root.querySelector('.ov-goal')?.classList.contains('ov-goal--split')).toBe(false);
  });
});

describe('OverviewTile problem (#792)', () => {
  it('names the console app’s new permissions to accept instead of “GitHub didn’t respond”', async () => {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(OverviewTile);
    fixture.componentRef.setInput('project', {
      kind: 'failed',
      slug: 'broken',
      name: 'Broken',
      problem: 'github-permission-not-accepted',
    } satisfies OverviewProject);
    fixture.componentRef.setInput('now', NOW);
    await fixture.whenStable();
    const problem = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="problem"]');
    expect(problem?.textContent?.trim()).toBe(
      'Не удалось прочитать: новые разрешения приложения консоли не приняты на GitHub',
    );
  });
});

describe('OverviewTile actions on the footer line (#1145 X8)', () => {
  @Component({
    imports: [OverviewTile],
    template: `
      <tc-overview-tile [project]="row" [now]="now">
        <div tc-tile-actions><button type="button">Commands</button></div>
      </tc-overview-tile>
    `,
  })
  class Host {
    readonly row = project('2026-10-16');
    readonly now = NOW;
  }

  const realObserver = globalThis.ResizeObserver;
  const observed: Element[] = [];
  const unobserved: Element[] = [];
  const disconnect = vi.fn();

  beforeEach(() => {
    observed.length = 0;
    unobserved.length = 0;
    disconnect.mockClear();
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        observed.push(target);
        this.callback([], this as unknown as ResizeObserver);
      }
      unobserve(target: Element): void {
        unobserved.push(target);
      }
      disconnect(): void {
        disconnect();
      }
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = realObserver;
  });

  it('gives the footer the width of the projected actions, and stops watching when the tile goes', async () => {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const tile = (fixture.nativeElement as HTMLElement).querySelector('tc-overview-tile') as HTMLElement;

    expect(observed).toEqual([tile.querySelector('[tc-tile-actions]')]);
    expect(tile.style.getPropertyValue(ACTIONS_WIDTH)).toMatch(/^\d+(\.\d+)?px$/);

    fixture.destroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('watches nothing when the tile has no actions', async () => {
    await renderBare();
    expect(observed).toEqual([]);
  });

  it('reserves room for actions projected after the first render, and frees it when they go (#1246)', async () => {
    @Component({
      imports: [OverviewTile],
      template: `
        <tc-overview-tile [project]="row" [now]="now">
          @if (withActions()) {
            <div tc-tile-actions><button type="button">Commands</button></div>
          }
        </tc-overview-tile>
      `,
    })
    class LateHost {
      readonly row = project('2026-10-16');
      readonly now = NOW;
      readonly withActions = signal(false);
    }

    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(LateHost);
    await fixture.whenStable();
    const tile = (fixture.nativeElement as HTMLElement).querySelector('tc-overview-tile') as HTMLElement;
    expect(observed).toEqual([]);
    expect(tile.style.getPropertyValue(ACTIONS_WIDTH)).toBe('');

    fixture.componentInstance.withActions.set(true);
    await settleChildren(fixture);
    const actions = tile.querySelector('[tc-tile-actions]');
    expect(actions).not.toBeNull();
    expect(observed).toEqual([actions]);
    expect(tile.style.getPropertyValue(ACTIONS_WIDTH)).toMatch(/^\d+(\.\d+)?px$/);

    fixture.componentInstance.withActions.set(false);
    await settleChildren(fixture);
    expect(unobserved).toEqual([actions]);
    expect(tile.style.getPropertyValue(ACTIONS_WIDTH)).toBe('');

    fixture.destroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('moves its watch to the new actions when one actions block is swapped for another (#1293)', async () => {
    @Component({
      imports: [OverviewTile],
      template: `
        <tc-overview-tile [project]="row" [now]="now">
          @if (variant() === 'first') {
            <div tc-tile-actions data-variant="first"><button type="button">Commands</button></div>
          } @else {
            <div tc-tile-actions data-variant="second"><button type="button">Resume</button></div>
          }
        </tc-overview-tile>
      `,
    })
    class SwapHost {
      readonly row = project('2026-10-16');
      readonly now = NOW;
      readonly variant = signal<'first' | 'second'>('first');
    }

    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(SwapHost);
    await settleChildren(fixture);
    const tile = (fixture.nativeElement as HTMLElement).querySelector('tc-overview-tile') as HTMLElement;
    const first = tile.querySelector('[tc-tile-actions][data-variant="first"]');
    expect(first).not.toBeNull();
    expect(observed).toEqual([first]);

    fixture.componentInstance.variant.set('second');
    await settleChildren(fixture);
    const second = tile.querySelector('[tc-tile-actions][data-variant="second"]');
    expect(second).not.toBeNull();
    expect(tile.querySelector('[data-variant="first"]')).toBeNull();
    expect(unobserved).toEqual([first]);
    expect(observed).toEqual([first, second]);
    expect(tile.style.getPropertyValue(ACTIONS_WIDTH)).toMatch(/^\d+(\.\d+)?px$/);

    fixture.destroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  /** Renders, then lets the tile's MutationObserver (a microtask) see the new children. */
  async function settleChildren(fixture: ComponentFixture<unknown>): Promise<void> {
    await fixture.whenStable();
    await Promise.resolve();
  }

  async function renderBare(): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(OverviewTile);
    fixture.componentRef.setInput('project', project('2026-10-16'));
    fixture.componentRef.setInput('now', NOW);
    await fixture.whenStable();
  }
});
