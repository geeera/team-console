import { addAriaReferencedId, removeAriaReferencedId } from '@angular/cdk/a11y';
import { DIALOG_DATA } from '@angular/cdk/dialog';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Overlay, type ConnectedPosition } from '@angular/cdk/overlay';
import { ComponentPortal, type ComponentType } from '@angular/cdk/portal';
import { Injector, type ComponentRef } from '@angular/core';
import { Subscription } from 'rxjs';
import { BREAKPOINTS } from '../../tokens/breakpoints';

/** How a kit picker shows its panel (#1423 S9b): a popover under its control on a Mac, a bottom sheet on the phone. */
export type PanelPresentation = 'popover' | 'sheet';

export function panelPresentationOf(injector: Injector): PanelPresentation {
  return injector.get(BreakpointObserver).isMatched(BREAKPOINTS.phone) ? 'sheet' : 'popover';
}

export interface AnchoredPopoverOptions<D> {
  /** What the pane is placed against. */
  readonly origin: HTMLElement;
  /** A press inside it is not "outside" (the trigger toggles the popover itself). Defaults to `origin`. */
  readonly owner?: HTMLElement;
  readonly panelClass: string;
  /** `start`: under the origin's start edge first (a field); `end`: under its end edge first (a menu button). */
  readonly align: 'start' | 'end';
  /** Pixels between the origin and the pane, kept from the viewport's edges too. */
  readonly gap?: number;
  readonly minWidth?: number;
  /** The panel's `DIALOG_DATA`, as a sheet would hand it. */
  readonly data: D;
  /** A press outside the pane and the owner. */
  readonly onOutside: () => void;
  /** The pane went away without `dispose` (the CDK detached it: a scroll strategy, a navigation). */
  readonly onDetach?: () => void;
}

export interface AnchoredPopover<C> {
  readonly panel: ComponentRef<C>;
  /** Stops listening and unlinks the pane from its modal host; the pane stays until `dispose` (an exit animation). */
  release(): void;
  /** Releases and removes the pane. */
  dispose(): void;
}

function positionsOf(align: 'start' | 'end', gap: number): ConnectedPosition[] {
  const sides: readonly ('start' | 'end')[] = align === 'start' ? ['start', 'end'] : ['end', 'start'];
  return sides.flatMap((x): ConnectedPosition[] => [
    { originX: x, originY: 'bottom', overlayX: x, overlayY: 'top', offsetY: gap },
    { originX: x, originY: 'top', overlayX: x, overlayY: 'bottom', offsetY: -gap },
  ]);
}

/**
 * The popover half of the kit's pickers (Select, DatePicker, Menu; #1423 S9b): a CDK overlay pane anchored to the
 * control with its `DIALOG_DATA`, the Escape routing and the outside-press close.
 *
 * The pane lives in the CDK's overlay container at the end of `<body>`, outside any `aria-modal` host the control sits
 * in (a dialog, the design editor's ModalLayer), where VoiceOver would not reach it. Like Angular Material's select,
 * the host then `aria-owns` the pane for as long as it is open, so assistive tech reads it as part of the dialog.
 */
export function openAnchoredPopover<C, D>(
  injector: Injector,
  component: ComponentType<C>,
  options: AnchoredPopoverOptions<D>,
): AnchoredPopover<C> {
  const overlay = injector.get(Overlay);
  const gap = options.gap ?? 0;
  const ref = overlay.create({
    positionStrategy: overlay
      .position()
      .flexibleConnectedTo(options.origin)
      .withPositions(positionsOf(options.align, gap))
      .withPush(true)
      .withViewportMargin(gap),
    scrollStrategy: overlay.scrollStrategies.reposition(),
    panelClass: options.panelClass,
    ...(options.minWidth === undefined ? {} : { minWidth: options.minWidth }),
  });
  const panelInjector = Injector.create({
    parent: injector,
    providers: [{ provide: DIALOG_DATA, useValue: options.data }],
  });
  const panel = ref.attach(new ComponentPortal(component, null, panelInjector));
  const owner = options.owner ?? options.origin;
  const paneId = ref.overlayElement.id;
  const modal = options.origin.closest('[aria-modal="true"]');
  if (modal !== null) {
    addAriaReferencedId(modal, 'aria-owns', paneId);
  }
  const events = new Subscription();
  // Being subscribed makes this the overlay the CDK sends Escape to, so a dialog under it stays open; the panel handles
  // the key itself.
  events.add(ref.keydownEvents().subscribe());
  events.add(
    ref.outsidePointerEvents().subscribe((event) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null || !owner.contains(target)) {
        options.onOutside();
      }
    }),
  );
  const onDetach = options.onDetach;
  if (onDetach !== undefined) {
    events.add(ref.detachments().subscribe(() => onDetach()));
  }
  let isReleased = false;
  const release = (): void => {
    if (isReleased) {
      return;
    }
    isReleased = true;
    events.unsubscribe();
    if (modal !== null) {
      removeAriaReferencedId(modal, 'aria-owns', paneId);
    }
  };
  return {
    panel,
    release,
    dispose: () => {
      release();
      ref.dispose();
    },
  };
}
