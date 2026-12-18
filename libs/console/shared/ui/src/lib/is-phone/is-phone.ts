import { BreakpointObserver } from '@angular/cdk/layout';
import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { BREAKPOINTS, type Breakpoint } from '../../tokens/breakpoints';

/** One of `BREAKPOINTS` as a signal: the observer's current match first (no flash), then every resize. */
function breakpointSignal(breakpoint: Breakpoint): Signal<boolean> {
  const breakpoints = inject(BreakpointObserver);
  const query = BREAKPOINTS[breakpoint];
  return toSignal(breakpoints.observe(query).pipe(map((result) => result.matches)), {
    initialValue: breakpoints.isMatched(query),
  });
}

/**
 * Whether the viewport is at the phone breakpoint, as a signal that starts with the observer's current
 * match (no flash) and follows resizes. Shared by the overview, needs-you and project-space pages, and by
 * `SrOnlyOnPhone`, so the breakpoint logic lives in one place. Call it from a field initializer or
 * constructor, where Angular's injection context is available — the same place `inject()` is called.
 */
export function isPhoneSignal(): Signal<boolean> {
  return breakpointSignal('phone');
}

/**
 * Whether the viewport is under the sidebar's width (`BREAKPOINTS.tablet`, the phone included): the shell shows its
 * top bar there instead of the sidebar. Same contract as `isPhoneSignal`.
 */
export function isTabletSignal(): Signal<boolean> {
  return breakpointSignal('tablet');
}
