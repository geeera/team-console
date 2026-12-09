import { InteractivityChecker } from '@angular/cdk/a11y';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { inertOutside, ModalLayer } from './modal-layer';

@Component({
  imports: [ModalLayer],
  template: `<nav data-testid="sidebar"><button type="button" data-testid="opener">Open</button></nav>
    <main>
      <p data-testid="beside">Board</p>
      @if (isOpen()) {
        <section tcModalLayer aria-label="Editor" data-testid="layer">
          <h2 tabindex="-1" cdkFocusInitial>Editor</h2>
          <button type="button" data-testid="first">First</button>
          <button type="button" data-testid="last">Last</button>
        </section>
      }
    </main>`,
})
class Host {
  readonly isOpen = signal(false);
}

// jsdom has no layout, so the CDK's checker would find nothing visible; the real browser is the e2e's (#1315).
const checker: Pick<InteractivityChecker, 'isFocusable' | 'isTabbable' | 'isVisible' | 'isDisabled'> = {
  isDisabled: (element) => element.hasAttribute('disabled'),
  isVisible: () => true,
  isFocusable: (element) => element.tabIndex >= -1 && element.matches('button, [tabindex]'),
  isTabbable: (element) => element.tabIndex >= 0 && element.matches('button, [tabindex]'),
};

describe('ModalLayer', () => {
  let overlay: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: InteractivityChecker, useValue: checker }] });
    overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    document.body.append(overlay);
  });

  afterEach(() => overlay.remove());

  function find(root: HTMLElement, id: string): HTMLElement {
    const element = root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (element === null) throw new Error(`no ${id}`);
    return element;
  }

  async function openHost(): Promise<{
    root: HTMLElement;
    fixture: ReturnType<typeof TestBed.createComponent<Host>>;
  }> {
    const fixture = TestBed.createComponent(Host);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    find(root, 'opener').focus();
    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    return { root, fixture };
  }

  it('is a modal dialog', async () => {
    const { root } = await openHost();
    const layer = find(root, 'layer');

    expect(layer.getAttribute('role')).toBe('dialog');
    expect(layer.getAttribute('aria-modal')).toBe('true');
  });

  it('moves focus to the initial element inside on open', async () => {
    const { root } = await openHost();

    expect(document.activeElement).toBe(root.querySelector('h2'));
  });

  it('makes the shell outside inert and leaves the overlay container reachable', async () => {
    const { root } = await openHost();

    expect(find(root, 'sidebar').hasAttribute('inert')).toBe(true);
    expect(find(root, 'beside').hasAttribute('inert')).toBe(true);
    expect(find(root, 'layer').hasAttribute('inert')).toBe(false);
    expect(overlay.hasAttribute('inert')).toBe(false);
  });

  it('wraps Tab from the last control back inside', async () => {
    const { root } = await openHost();
    // The CDK trap's anchors bracket the layer: reaching the end one sends focus to the first tabbable control.
    const end = find(root, 'layer').nextElementSibling as HTMLElement;
    expect(end.classList).toContain('cdk-focus-trap-anchor');
    end.focus();

    expect(document.activeElement).toBe(find(root, 'first'));
  });

  it('lifts inert and gives focus back to the opener on close', async () => {
    const { root, fixture } = await openHost();
    find(root, 'last').focus();
    fixture.componentInstance.isOpen.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();

    expect(find(root, 'sidebar').hasAttribute('inert')).toBe(false);
    expect(find(root, 'beside').hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(find(root, 'opener'));
  });
});

describe('inertOutside', () => {
  it('leaves siblings that were already inert as they were', () => {
    document.body.innerHTML =
      '<div id="a" inert></div><div id="b"></div><div id="c"><div id="layer"></div></div>';
    const undo = inertOutside(document.getElementById('layer') as HTMLElement);

    expect(document.getElementById('b')?.hasAttribute('inert')).toBe(true);
    undo();

    expect(document.getElementById('a')?.hasAttribute('inert')).toBe(true);
    expect(document.getElementById('b')?.hasAttribute('inert')).toBe(false);
    document.body.innerHTML = '';
  });
});
