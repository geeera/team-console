import { Component, DestroyRef, ElementRef, inject, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Menu, type MenuSpec } from './menu';

@Component({
  selector: 'tc-menu-host',
  template: `<button #opener type="button">Open</button>`,
})
class MenuHost {
  readonly menu = inject(Menu);
  readonly destroyRef = inject(DestroyRef);
  readonly opener = viewChild.required<ElementRef<HTMLButtonElement>>('opener');
}

const SPEC: MenuSpec = {
  label: 'Move TC-408',
  title: 'TC-408 · where to move it',
  groups: [
    {
      label: 'Sprints',
      items: [
        { id: 'here', label: 'To Sprint 03 — current', off: "It's here now" },
        { id: 's4', label: 'To Sprint 04', hint: '5 tasks · demo Nov 27' },
        { id: 's5', label: 'To Sprint 05', hint: 'Already 9 tasks', hintTone: 'warning' },
      ],
    },
    { items: [{ id: 'backlog', label: 'To the backlog' }] },
  ],
};

function setup(isPhone = false) {
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      {
        provide: BreakpointObserver,
        useValue: { isMatched: () => isPhone, observe: () => ({ pipe: () => null }) },
      },
    ],
  });
  const fixture = TestBed.createComponent(MenuHost);
  fixture.detectChanges();
  return fixture;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  TestBed.tick();
}

function items(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.tc-menu__item'));
}

function key(target: Element, name: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
}

describe('Menu', () => {
  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());
  });

  it('opens a role=menu popover with focus on the first item that can be picked', async () => {
    const fixture = setup();
    const opened = fixture.componentInstance.menu.open(
      fixture.componentInstance.opener().nativeElement,
      SPEC,
    );
    await settle();
    const menu = document.querySelector('[role="menu"]');
    expect(menu?.getAttribute('aria-label')).toBe('Move TC-408');
    expect(items().map((item) => item.getAttribute('role'))).toEqual([
      'menuitem',
      'menuitem',
      'menuitem',
      'menuitem',
    ]);
    expect(document.activeElement).toBe(items()[1]);
    key(items()[1] as HTMLElement, 'Escape');
    await expect(opened).resolves.toBeNull();
    expect(document.activeElement).toBe(fixture.componentInstance.opener().nativeElement);
  });

  it('keeps an off item focusable, says why when it is picked, and never resolves with it', async () => {
    const fixture = setup();
    const opened = fixture.componentInstance.menu.open(
      fixture.componentInstance.opener().nativeElement,
      SPEC,
    );
    await settle();
    const here = items()[0] as HTMLElement;
    expect(here.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(here.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      "It's here now",
    );
    here.click();
    await settle();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain("It's here now");
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    (items()[3] as HTMLElement).click();
    await expect(opened).resolves.toBe('backlog');
  });

  it('turns an item off in place when a reason has come up since the menu opened (#1733)', async () => {
    const fixture = setup();
    let reason: string | null = null;
    const opened = fixture.componentInstance.menu.open(fixture.componentInstance.opener().nativeElement, {
      label: 'More',
      groups: [{ items: [{ id: 'fix', label: 'Fix it', offNow: () => reason ?? undefined }] }],
    });
    await settle();
    const fix = items()[0] as HTMLElement;
    expect(fix.getAttribute('aria-disabled')).toBeNull();
    reason = 'Not available right now';
    fix.click();
    await settle();
    expect(fix.getAttribute('aria-disabled')).toBe('true');
    expect(fix.textContent).toContain('Not available right now');
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain('Not available right now');
    fix.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(opened).resolves.toBeNull();
  });

  it('moves with the arrows, Home and End, wrapping at the ends', async () => {
    const fixture = setup();
    void fixture.componentInstance.menu.open(fixture.componentInstance.opener().nativeElement, SPEC);
    await settle();
    const list = items();
    key(list[1] as HTMLElement, 'ArrowDown');
    expect(document.activeElement).toBe(list[2]);
    key(list[2] as HTMLElement, 'End');
    expect(document.activeElement).toBe(list[3]);
    key(list[3] as HTMLElement, 'ArrowDown');
    expect(document.activeElement).toBe(list[0]);
    key(list[0] as HTMLElement, 'ArrowUp');
    expect(document.activeElement).toBe(list[3]);
    key(list[3] as HTMLElement, 'Home');
    expect(document.activeElement).toBe(list[0]);
  });

  it('keeps one tab stop in the list, on the item last focused (#1517)', async () => {
    const fixture = setup();
    void fixture.componentInstance.menu.open(fixture.componentInstance.opener().nativeElement, SPEC);
    await settle();
    const stops = (): (string | null)[] => items().map((item) => item.getAttribute('tabindex'));
    expect(stops()).toEqual(['-1', '0', '-1', '-1']);

    key(items()[1] as HTMLElement, 'ArrowDown');
    await settle();
    expect(stops()).toEqual(['-1', '-1', '0', '-1']);
  });

  it('a picker is menuitemradio with focus on the checked value', async () => {
    const fixture = setup();
    void fixture.componentInstance.menu.open(fixture.componentInstance.opener().nativeElement, {
      label: 'Status TC-408',
      radio: true,
      groups: [
        {
          items: [
            { id: 'proposed', label: 'Proposed' },
            { id: 'approved', label: 'Approved', checked: true },
          ],
        },
      ],
    });
    await settle();
    expect(items().map((item) => [item.getAttribute('role'), item.getAttribute('aria-checked')])).toEqual([
      ['menuitemradio', 'false'],
      ['menuitemradio', 'true'],
    ]);
    expect(document.activeElement).toBe(items()[1]);
  });

  it('is owned by an aria-modal host its opener sits in while open (#1439)', async () => {
    const fixture = setup();
    const opener = fixture.componentInstance.opener().nativeElement;
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    opener.parentElement?.insertBefore(modal, opener);
    modal.append(opener);
    const opened = fixture.componentInstance.menu.open(opener, SPEC);
    await settle();
    const pane = document.querySelector('[role="menu"]')?.closest('.cdk-overlay-pane');
    expect(pane?.id).toBeTruthy();
    expect(modal.getAttribute('aria-owns')?.split(' ')).toContain(pane?.id);
    key(document.querySelector('[role="menu"]') as HTMLElement, 'Escape');
    await expect(opened).resolves.toBeNull();
    expect(modal.getAttribute('aria-owns') ?? '').toBe('');
  });

  it('disposes its popover once the opener is destroyed, and resolves without a pick', async () => {
    const fixture = setup();
    const host = fixture.componentInstance;
    const opened = host.menu.open(host.opener().nativeElement, SPEC, host.destroyRef);
    await settle();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();

    fixture.destroy();

    await expect(opened).resolves.toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('.cdk-overlay-pane')).toBeNull();
  });

  it('closes its sheet once the opener is destroyed on the phone', async () => {
    const fixture = setup(true);
    const host = fixture.componentInstance;
    const opened = host.menu.open(host.opener().nativeElement, SPEC, host.destroyRef);
    await settle();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();

    fixture.destroy();

    await expect(opened).resolves.toBeNull();
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  });

  it('stops watching the opener once it closed by itself', async () => {
    const fixture = setup();
    const host = fixture.componentInstance;
    const opened = host.menu.open(host.opener().nativeElement, SPEC, host.destroyRef);
    await settle();
    key(document.querySelector('[role="menu"]') as HTMLElement, 'Escape');
    await expect(opened).resolves.toBeNull();
    const second = host.menu.open(host.opener().nativeElement, SPEC);
    await settle();

    fixture.destroy();

    // Only a menu opened with the destroyed lifetime is bound to it: one opened without stays up.
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    key(document.querySelector('[role="menu"]') as HTMLElement, 'Escape');
    await expect(second).resolves.toBeNull();
  });

  it.each([
    ['popover', false],
    ['sheet', true],
  ])(
    'opens no %s for an opener destroyed before the call, as while «Ещё»’s chunk loads',
    async (_kind, isPhone) => {
      const fixture = setup(isPhone);
      const host = fixture.componentInstance;
      const opener = host.opener().nativeElement;
      fixture.destroy();

      await expect(host.menu.open(opener, SPEC, host.destroyRef)).resolves.toBeNull();
      await settle();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.querySelector('.cdk-overlay-pane')).toBeNull();
    },
  );
});
