import { By } from '@angular/platform-browser';
import { NgTemplateOutlet } from '@angular/common';
import {
  ApplicationInitStatus,
  Component,
  computed,
  signal,
  type TemplateRef,
  viewChild,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Button } from '../button/button';
import { Menu, type MenuSpec } from '../menu/menu';
import { blockedOf } from './action-bar-menu';
import { ACTION_BAR, ActionBar, ActionBarItem, actionsToCollapse, inDocumentOrder } from './action-bar';

describe('actionsToCollapse', () => {
  it('keeps every action when the row fits', () => {
    expect(actionsToCollapse([100, 100, 100], [false, false, false], 8, 60, 316)).toEqual([]);
  });

  it('moves the first unpinned actions out until the row and «Ещё» fit', () => {
    // 3 × 100 + 2 gaps = 316 > 300; with «Ещё»: 316 + 8 + 60 = 384 → drop the first (276), then fits.
    expect(actionsToCollapse([100, 100, 100], [false, false, false], 8, 60, 300)).toEqual([0]);
    expect(actionsToCollapse([100, 100, 100], [false, false, false], 8, 60, 200)).toEqual([0, 1]);
  });

  it('never moves a pinned action, even when the pinned ones alone do not fit', () => {
    expect(actionsToCollapse([100, 100, 100], [false, true, true], 8, 60, 150)).toEqual([0]);
    expect(actionsToCollapse([100, 100], [true, true], 8, 60, 50)).toEqual([]);
  });

  it('skips pinned actions in DOM order and takes the next unpinned one', () => {
    expect(actionsToCollapse([100, 100, 100], [true, false, false], 8, 60, 280)).toEqual([1]);
  });

  it('folds pinned actions too with foldsPinned, the last first, once the unpinned ones are gone (#1423 S9a)', () => {
    // Unpinned first: 0 out leaves 100 + 8 + 100 + 8 + 60 = 276 ≤ 280.
    expect(actionsToCollapse([100, 100, 100], [true, false, true], 8, 60, 280, true)).toEqual([1]);
    // 1 out leaves 276 > 200; then the last pinned (2): 168 ≤ 200.
    expect(actionsToCollapse([100, 100, 100], [true, false, true], 8, 60, 200, true)).toEqual([1, 2]);
    // Nothing fits but «Ещё»: every action folds, reported in DOM order.
    expect(actionsToCollapse([100, 100, 100], [true, false, true], 8, 60, 70, true)).toEqual([0, 1, 2]);
    // Without it the pinned ones stay.
    expect(actionsToCollapse([100, 100, 100], [true, false, true], 8, 60, 70)).toEqual([1]);
  });
});

describe('blockedOf', () => {
  it('reads why a folded action cannot be pressed from its button: busy, off with its reason, off without one', () => {
    const reason = document.createElement('span');
    reason.id = 'why-off';
    reason.textContent = '  Nothing   to share ';
    document.body.append(reason);
    const button = document.createElement('button');
    expect(blockedOf(null)).toBeNull();
    expect(blockedOf(button)).toBeNull();
    button.setAttribute('aria-busy', 'true');
    expect(blockedOf(button)).toEqual({ kind: 'busy', reason: null });
    button.removeAttribute('aria-busy');
    button.disabled = true;
    expect(blockedOf(button)).toEqual({ kind: 'unavailable', reason: null });
    button.setAttribute('aria-describedby', 'why-off missing');
    expect(blockedOf(button)).toEqual({ kind: 'unavailable', reason: 'Nothing to share' });
    reason.remove();
  });
});

@Component({
  imports: [ActionBar, ActionBarItem, Button],
  template: `
    <tc-action-bar [collapse]="collapse()" [foldPinned]="foldPinned()">
      @if (hasLate()) {
        <button tc-button type="button" data-testid="late" tcAction="Late" tcActionLate>Late</button>
      }
      <button
        tc-button
        type="button"
        data-testid="export"
        tcAction="Export"
        tcActionIcon="share"
        [attr.aria-busy]="exportBusy() ? 'true' : null"
        (click)="pressed.set('export')"
      >
        Export <kbd>E</kbd>
      </button>
      <button
        tc-button
        type="button"
        data-testid="share"
        tcAction="Share"
        [attr.aria-disabled]="shareOff() ? 'true' : null"
        [attr.aria-describedby]="shareOff() ? 'share-why' : null"
        (click)="pressed.set('share')"
      >
        Share
      </button>
      <button
        tc-button
        type="button"
        data-testid="create"
        tcAction="Create"
        tcActionPinned
        (click)="pressed.set('create')"
      >
        Create
      </button>
    </tc-action-bar>
    <p id="share-why">Nothing to share yet</p>
  `,
})
class Host {
  readonly collapse = signal(true);
  readonly hasLate = signal(false);
  readonly foldPinned = signal(false);
  readonly pressed = signal<string | null>(null);
  readonly shareOff = signal(false);
  readonly exportBusy = signal(false);
}

const WIDTH = 100;
const MORE_WIDTH = 60;

async function render(available: number, { hasLate = false } = {}) {
  TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n()] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.hasLate.set(hasLate);
  const root = fixture.nativeElement as HTMLElement;
  fixture.detectChanges();
  const bar = root.querySelector('tc-action-bar') as HTMLElement;
  Object.defineProperty(bar, 'clientWidth', { configurable: true, value: available });
  bar.querySelectorAll<HTMLElement>('button').forEach((button) => {
    const width = button.dataset['testid'] === 'action-bar-more' ? MORE_WIDTH : WIDTH;
    button.getBoundingClientRect = () => ({ width }) as DOMRect;
  });
  await fixture.whenStable();
  fixture.debugElement.query((node) => node.name === 'tc-action-bar').componentInstance.measure();
  fixture.detectChanges();
  return { fixture, root, bar, more: root.querySelector('[data-testid="action-bar-more"]') as HTMLElement };
}

const shown = (element: Element | null): boolean => (element as HTMLElement).style.display !== 'none';

describe('ActionBar', () => {
  it('shows every action and no «Ещё» when they fit', async () => {
    const { root, more } = await render(400);
    expect(
      ['export', 'share', 'create'].every((id) => shown(root.querySelector(`[data-testid="${id}"]`))),
    ).toBe(true);
    expect(shown(more)).toBe(false);
  });

  it('moves the first actions into «Ещё», which says it opens a menu', async () => {
    const { root, bar, more } = await render(250);
    expect(shown(root.querySelector('[data-testid="export"]'))).toBe(false);
    expect(shown(root.querySelector('[data-testid="share"]'))).toBe(false);
    expect(shown(root.querySelector('[data-testid="create"]'))).toBe(true);
    expect(shown(more)).toBe(true);
    expect(more.textContent).toContain('Ещё');
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(bar.dataset['collapsed']).toBe('2');
  });

  describe('with an action that comes late (#1693)', () => {
    const inRow = (root: HTMLElement) =>
      ['late', 'export', 'share', 'create'].filter((id) => {
        const action = root.querySelector(`[data-testid="${id}"]`);
        return action !== null && shown(action);
      });

    it('shows it beside the others when all fit, and asks the neighbour for nothing', async () => {
      const { root, bar, more } = await render(450, { hasLate: true });
      expect(inRow(root)).toEqual(['late', 'export', 'share', 'create']);
      expect(shown(more)).toBe(false);
      expect(bar.classList).not.toContain('tc-action-bar--insists');
    });

    it('asks the neighbour for the room rather than fold the others, which fitted without it', async () => {
      const { root, bar, more } = await render(330, { hasLate: true });
      expect(inRow(root)).toEqual(['late', 'export', 'share', 'create']);
      expect(shown(more)).toBe(false);
      expect(bar.classList).toContain('tc-action-bar--insists');
    });

    it('joins the others in «Ещё» and changes nothing else in the row', async () => {
      const without = await render(280);
      const before = inRow(without.root);
      TestBed.resetTestingModule();
      const { root, bar, more } = await render(280, { hasLate: true });
      expect(inRow(root)).toEqual(before);
      expect(shown(more)).toBe(true);
      expect(bar.dataset['collapsed']).toBe('2');
      expect(bar.classList).not.toContain('tc-action-bar--insists');
    });
  });

  it('lists the hidden actions by their names and presses the one picked', async () => {
    const { fixture, more } = await render(250);
    let spec: MenuSpec | null = null;
    vi.spyOn(TestBed.inject(Menu), 'open').mockImplementation(async (_opener, given) => {
      spec = given;
      return '0';
    });
    more.click();
    await fixture.whenStable();
    const opened = spec as MenuSpec | null;
    expect(opened?.label).toBe('Другие действия');
    expect(opened?.groups[0]?.items.map((item) => [item.label, item.icon ?? null])).toEqual([
      ['Export', 'share'],
      ['Share', null],
    ]);
    expect(fixture.componentInstance.pressed()).toBe('export');
  });

  it('keeps a hidden action that is off or busy off in the menu, with its reason, and never presses it', async () => {
    const { fixture, more } = await render(250);
    fixture.componentInstance.shareOff.set(true);
    fixture.componentInstance.exportBusy.set(true);
    fixture.detectChanges();
    let spec: MenuSpec | null = null;
    let pick: string | null = '1';
    vi.spyOn(TestBed.inject(Menu), 'open').mockImplementation(async (_opener, given) => {
      spec = given;
      return pick;
    });
    more.click();
    await fixture.whenStable();
    const opened = spec as MenuSpec | null;
    expect(opened?.groups[0]?.items.map((item) => [item.label, item.off ?? null])).toEqual([
      ['Export', 'Уже выполняется'],
      ['Share', 'Nothing to share yet'],
    ]);
    expect(fixture.componentInstance.pressed()).toBeNull();

    // Disabled without a reason to point at: it says it is unavailable now.
    const button = fixture.nativeElement.querySelector('[data-testid="export"]') as HTMLButtonElement;
    button.removeAttribute('aria-busy');
    button.disabled = true;
    pick = null;
    more.click();
    await fixture.whenStable();
    expect((spec as MenuSpec | null)?.groups[0]?.items[0]?.off).toBe('Сейчас недоступно');
  });

  it('measures once on the next frame however many sizes the observer reports, and never after it is gone (#1423 S9b)', async () => {
    // The observer the bar made: its callback, and what it was told to watch.
    const observer = { callback: null as (() => void) | null, watched: 0 };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          observer.callback = callback;
        }
        observe(): void {
          observer.watched += 1;
        }
        disconnect(): void {
          observer.watched = 0;
        }
      },
    );
    const observed = (): void => observer.callback?.();
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame += 1;
      frames.set(nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    try {
      const { fixture, root, bar } = await render(400);
      const instance = fixture.debugElement.query((node) => node.name === 'tc-action-bar').componentInstance;
      const measure = vi.spyOn(instance, 'measure');
      expect(observer.callback).not.toBeNull();
      expect(observer.watched).toBeGreaterThan(0);
      frames.clear();

      // Showing or hiding actions inside the observer's own callback is the ResizeObserver loop: it waits a frame.
      Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 250 });
      observed();
      observed();
      expect(measure).not.toHaveBeenCalled();
      expect(frames.size).toBe(1);
      [...frames.values()][0]?.(0);
      expect(measure).toHaveBeenCalledTimes(1);
      fixture.detectChanges();
      expect(shown(root.querySelector('[data-testid="export"]'))).toBe(false);

      frames.clear();
      observed();
      const [pending] = [...frames.keys()];
      fixture.destroy();
      expect(frames.has(pending ?? -1)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never takes a second row when every action can fold, not even before it is measured (#1555)', async () => {
    const { fixture, bar } = await render(400);
    const isOneRow = () => bar.classList.contains('tc-action-bar--one-row');
    // Pinned actions wider than the row still wrap.
    expect(isOneRow()).toBe(false);
    fixture.componentInstance.foldPinned.set(true);
    fixture.detectChanges();
    expect(isOneRow()).toBe(true);
    // Without folding the bar wraps, whatever could fold.
    fixture.componentInstance.collapse.set(false);
    fixture.detectChanges();
    expect(isOneRow()).toBe(false);
  });

  it('wraps instead of collapsing when collapse is off', async () => {
    const { fixture, root, more } = await render(250);
    fixture.componentInstance.collapse.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      ['export', 'share', 'create'].every((id) => shown(root.querySelector(`[data-testid="${id}"]`))),
    ).toBe(true);
    expect(shown(more)).toBe(false);
  });
});

describe('ActionBarItem', () => {
  @Component({
    imports: [ActionBarItem],
    template: `<span tcAction="Wrapped" style="display: contents"
      ><button type="button">A</button><a href="/b">B</a></span
    >`,
  })
  class ContentsHost {}

  it("measures a display: contents host by its children, from the first one's left to the last one's right", () => {
    TestBed.configureTestingModule({ imports: [ContentsHost] });
    const fixture = TestBed.createComponent(ContentsHost);
    fixture.detectChanges();
    const item = fixture.debugElement.query(By.directive(ActionBarItem)).injector.get(ActionBarItem);
    const [first, last] = item.boxes();
    expect(item.boxes()).toHaveLength(2);
    (first as HTMLElement).getBoundingClientRect = () => ({ left: 10, right: 90, width: 80 }) as DOMRect;
    (last as HTMLElement).getBoundingClientRect = () => ({ left: 100, right: 160, width: 60 }) as DOMRect;
    expect(item.width()).toBe(150);
  });
});

describe('ActionBar with actions from another view (#1423 S8)', () => {
  /** A screen that offers its actions as a template, the way a page offers its top-bar actions to the shell. */
  @Component({
    selector: 'tc-test-screen',
    imports: [ActionBarItem],
    template: `<ng-template #actions>
      <button
        type="button"
        data-testid="find"
        tcAction="Find"
        tcActionIcon="search"
        (click)="pressed.set('find')"
      >
        Find
      </button>
      <button type="button" data-testid="commands" tcAction="Commands" tcActionPinned>Commands</button>
    </ng-template>`,
  })
  class Screen {
    readonly actions = viewChild.required<TemplateRef<unknown>>('actions');
    readonly pressed = signal<string | null>(null);
  }

  @Component({
    imports: [ActionBar, ActionBarItem, NgTemplateOutlet, Screen],
    template: `
      <tc-test-screen />
      <tc-action-bar #bar compact>
        <ng-container [ngTemplateOutlet]="template()" [ngTemplateOutletInjector]="bar.outletInjector" />
        <button type="button" data-testid="settings" tcAction="Settings" [tcActionAttention]="attention()">
          Settings
        </button>
      </tc-action-bar>
    `,
  })
  class Shell {
    readonly screen = viewChild.required(Screen);
    readonly attention = signal<string | null>(null);
    readonly template = computed(() => this.screen().actions());
  }

  async function renderShell(available: number, attention: string | null = null) {
    TestBed.configureTestingModule({ imports: [Shell], providers: [provideConsoleI18n()] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(Shell);
    fixture.componentInstance.attention.set(attention);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const bar = root.querySelector('tc-action-bar') as HTMLElement;
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: available });
    bar.querySelectorAll<HTMLElement>('button').forEach((button) => {
      const width = button.dataset['testid'] === 'action-bar-more' ? MORE_WIDTH : WIDTH;
      button.getBoundingClientRect = () => ({ width }) as DOMRect;
    });
    fixture.debugElement.query((node) => node.name === 'tc-action-bar').componentInstance.measure();
    fixture.detectChanges();
    return { fixture, root, more: root.querySelector('[data-testid="action-bar-more"]') as HTMLElement };
  }

  it('folds the template’s actions with its own, in the order they stand, pinned ones kept', async () => {
    // find, commands, settings: 3 × 100 + 2 gaps > 250 → find goes first; commands is pinned, settings next.
    const { root, more } = await renderShell(250);
    expect(shown(root.querySelector('[data-testid="find"]'))).toBe(false);
    expect(shown(root.querySelector('[data-testid="commands"]'))).toBe(true);
    expect(shown(root.querySelector('[data-testid="settings"]'))).toBe(false);
    expect(shown(more)).toBe(true);
  });

  it('presses a template’s action picked from «Ещё», whose handler stays the screen’s', async () => {
    const { fixture, more } = await renderShell(250);
    let spec: MenuSpec | null = null;
    vi.spyOn(TestBed.inject(Menu), 'open').mockImplementation(async (_opener, given) => {
      spec = given;
      return '0';
    });
    more.click();
    await fixture.whenStable();
    expect((spec as MenuSpec | null)?.groups[0]?.items.map((item) => item.label)).toEqual([
      'Find',
      'Settings',
    ]);
    expect(fixture.componentInstance.screen().pressed()).toBe('find');
  });

  it('draws a compact «Ещё» as an icon button named by its label', async () => {
    const { more } = await renderShell(250);
    expect(more.matches('[tc-icon-button]')).toBe(true);
    expect(more.textContent?.trim()).toBe('');
    expect(more.getAttribute('aria-label')).toBe('Другие действия');
  });

  it('puts a dot on a compact «Ещё» and says why in its name while a folded action has something to say', async () => {
    const { more } = await renderShell(250, 'есть новые уведомления');
    expect(more.classList.contains('tc-icon-button--dot')).toBe(true);
    expect(more.querySelector('.tc-draft-dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(more.getAttribute('aria-label')).toBe('Другие действия, есть новые уведомления');
  });

  it('keeps «Ещё» plain when the action with something to say still stands in the row', async () => {
    // 3 × 100 > 280, so find folds; commands + settings + «Ещё» (260) then fit.
    const { root, more } = await renderShell(280, 'есть новые уведомления');
    expect(shown(root.querySelector('[data-testid="settings"]'))).toBe(true);
    expect(more.classList.contains('tc-icon-button--dot')).toBe(false);
    expect(more.getAttribute('aria-label')).toBe('Другие действия');
  });

  it('keeps the outlet injector to the bar alone, so the template’s other tokens still come from its own view', async () => {
    const { fixture } = await renderShell(400);
    const bar = fixture.debugElement.query((node) => node.name === 'tc-action-bar')
      .componentInstance as ActionBar;
    expect(bar.outletInjector.get(ACTION_BAR)).toBe(bar);
    expect(bar.outletInjector.get(Menu, null)).toBeNull();
  });
});

describe('inDocumentOrder', () => {
  it('sorts by position in the document and drops repeats', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(() => ({ element: document.createElement('span') }));
    document.body.append(a!.element, b!.element, c!.element);
    expect(inDocumentOrder([c!, a!, b!, a!])).toEqual([a, b, c]);
    [a, b, c].forEach((item) => item!.element.remove());
  });
});
