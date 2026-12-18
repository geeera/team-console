import { DIALOG_DATA } from '@angular/cdk/dialog';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, inject, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { openAnchoredPopover, panelPresentationOf } from './anchored-popover';

@Component({ selector: 'tc-probe-panel', template: `<p class="probe">{{ data.text }}</p>` })
class ProbePanel {
  readonly data = inject<{ readonly text: string }>(DIALOG_DATA);
}

describe('openAnchoredPopover (#1423 S9b)', () => {
  let isPhone = false;

  beforeEach(() => {
    isPhone = false;
    TestBed.configureTestingModule({
      providers: [{ provide: BreakpointObserver, useValue: { isMatched: () => isPhone } }],
    });
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container, [data-probe]').forEach((node) => node.remove());
  });

  function anchor(inModal: boolean): {
    origin: HTMLButtonElement;
    modal: HTMLElement | null;
    outside: HTMLElement;
  } {
    const origin = document.createElement('button');
    const outside = document.createElement('p');
    outside.dataset['probe'] = '';
    document.body.append(outside);
    if (!inModal) {
      origin.dataset['probe'] = '';
      document.body.append(origin);
      return { origin, modal: null, outside };
    }
    const modal = document.createElement('div');
    modal.dataset['probe'] = '';
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-owns', 'kept');
    modal.append(origin);
    document.body.append(modal);
    return { origin, modal, outside };
  }

  it('is a sheet on the phone and a popover elsewhere', () => {
    const injector = TestBed.inject(Injector);
    expect(panelPresentationOf(injector)).toBe('popover');
    isPhone = true;
    expect(panelPresentationOf(injector)).toBe('sheet');
  });

  it('renders the panel with its data and links the pane to the aria-modal host until released', () => {
    const { origin, modal } = anchor(true);
    const popover = openAnchoredPopover(TestBed.inject(Injector), ProbePanel, {
      origin,
      align: 'start',
      panelClass: 'probe-pane',
      data: { text: 'hello' },
      onOutside: () => undefined,
    });
    TestBed.tick();
    const pane = document.querySelector('.cdk-overlay-pane.probe-pane') as HTMLElement;
    expect(pane.querySelector('.probe')?.textContent).toBe('hello');
    expect(modal?.getAttribute('aria-owns')?.split(' ')).toEqual(['kept', pane.id]);

    popover.release();
    expect(modal?.getAttribute('aria-owns')).toBe('kept');
    // Released, the pane stays (an exit animation) until it is disposed.
    expect(document.querySelector('.probe-pane')).not.toBeNull();
    popover.dispose();
    expect(document.querySelector('.probe-pane')).toBeNull();
  });

  it('closes on a press outside, never on one inside the owner', () => {
    const { origin, outside } = anchor(false);
    let outsides = 0;
    const popover = openAnchoredPopover(TestBed.inject(Injector), ProbePanel, {
      origin,
      align: 'end',
      panelClass: 'probe-pane',
      data: { text: 'x' },
      onOutside: () => (outsides += 1),
    });
    TestBed.tick();
    origin.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(outsides).toBe(0);
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(outsides).toBe(1);
    popover.dispose();
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(outsides).toBe(1);
  });
});
