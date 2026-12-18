import { BreakpointObserver, type BreakpointState } from '@angular/cdk/layout';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { BREAKPOINTS } from '../../tokens/breakpoints';
import { SrOnlyWithTopBar } from './sr-only-with-top-bar';

@Component({
  imports: [SrOnlyWithTopBar],
  template: `<h1 tcSrOnlyWithTopBar tabindex="-1">Title</h1>`,
})
class Host {}

describe('SrOnlyWithTopBar', () => {
  async function render(underSidebar: boolean) {
    const state = new BehaviorSubject<BreakpointState>({ matches: underSidebar, breakpoints: {} });
    const observe = vi.fn(() => state.asObservable());
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        {
          provide: BreakpointObserver,
          useValue: { isMatched: () => state.value.matches, observe },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const heading = (fixture.nativeElement as HTMLElement).querySelector('h1') as HTMLElement;
    return { fixture, heading, state, observe };
  }

  it('hides the title visually under the sidebar width, where the top bar shows it, and keeps the heading', async () => {
    const { heading, observe } = await render(true);

    expect(observe).toHaveBeenCalledWith(BREAKPOINTS.tablet);
    expect(heading.classList.contains('tc-sr-only')).toBe(true);
    expect(heading.textContent).toBe('Title');
  });

  it('shows it beside the sidebar and follows the viewport as it changes', async () => {
    const { fixture, heading, state } = await render(false);
    expect(heading.classList.contains('tc-sr-only')).toBe(false);

    state.next({ matches: true, breakpoints: {} });
    await fixture.whenStable();
    expect(heading.classList.contains('tc-sr-only')).toBe(true);
  });

  it('stays hidden while it has focus and is still the active element', async () => {
    const { fixture, heading } = await render(true);
    document.body.appendChild(fixture.nativeElement);

    heading.focus();
    await fixture.whenStable();
    expect(document.activeElement).toBe(heading);
    expect(heading.classList.contains('tc-sr-only')).toBe(true);
  });
});
