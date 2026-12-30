import { ComponentType } from '@angular/cdk/portal';
import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Overlay } from '@angular/cdk/overlay';
import { DOCUMENT } from '@angular/common';
import { inject, Injectable, isSignal, type Signal, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BREAKPOINTS } from '../../tokens/breakpoints';
import { ConfirmDialog, ConfirmDialogData, ConfirmOptions } from './confirm-dialog';
import { OpenSheets } from './open-sheets';
import { SHEET_FRAME, SheetContainer, SheetFrame } from './sheet-container';
import { SheetCloseGuard } from './sheet-close-guard';
import { SheetFooterSlot } from './sheet-footer';
import { SheetScrollLocks, SheetScrollStrategy } from './sheet-scroll-lock';

export interface SheetOptions<D> {
  /**
   * Already translated; becomes the heading and the dialog's accessible name. A signal when the content swaps its
   * view in place and the heading follows (#1552: the runner help's «fixed» view).
   */
  readonly title: string | Signal<string>;
  /** Injected into the content component as `DIALOG_DATA`. */
  readonly data?: D;
  /** `alertdialog` for confirmations that interrupt; the default is a plain dialog. */
  readonly role?: 'dialog' | 'alertdialog';
  /** A CSS selector inside the content to focus first; the heading by default. */
  readonly autoFocus?: string;
  /** The id of an element inside the content that describes the dialog (`aria-describedby`). */
  readonly describedBy?: string;
  /**
   * `wide` gives the centred dialog `--sheet-dialog-w` instead of the confirmation width, `task` the New task form's
   * `--task-dialog-w` (#107); the sheet is full width.
   */
  readonly width?: 'default' | 'wide' | 'task';
  /** A quieter line under the title, e.g. where the result goes («в team-console»); part of the accessible name. */
  readonly subtitle?: string | Signal<string>;
  /**
   * #107: on the phone the content's primary footer action moves into the head, beside the title, where the keyboard
   * never covers it, and Close becomes a text button at the start. The dialog keeps both in the footer.
   */
  readonly headAction?: boolean;
  /**
   * `full` (#277): the sheet takes the whole screen on the phone and the dialog `--sheet-full-w × --sheet-full-h`
   * (within the viewport) elsewhere. The body then no longer scrolls or pads: the content fills it as a column and
   * owns the one scroller on screen. Takes precedence over `width`.
   * `tall` (#1693): as tall as a sheet may get from the first frame, whatever it holds, for a list whose rows arrive
   * while it is open: the frame hangs from its bottom edge, so one that grew would lift every row under a finger.
   */
  readonly size?: 'default' | 'tall' | 'full';
  /**
   * #1323: the sheet is one browser history entry. Back (the browser's, Android's) closes it in one step — through a
   * close guard when its content set one — and never leaves the page under it; closing it any other way drops the
   * entry again. Other sheets close on any back navigation, as the CDK does.
   */
  readonly historyEntry?: boolean;
}

let nextSheetId = 0;

/** The `history.state` key that marks a sheet's own entry (`SheetOptions.historyEntry`). */
const SHEET_HISTORY_KEY = 'tcSheet';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A fixed subtitle, or one that follows the content (#107: «в <project>» as the project picker changes). */
function subtitleOf(subtitle: string | Signal<string> | undefined): Signal<string> | null {
  if (subtitle === undefined) {
    return null;
  }
  return isSignal(subtitle) ? subtitle : signal(subtitle).asReadonly();
}

/**
 * The console's one dialog shell (#274): opens kit content as a bottom sheet on the phone or a centred dialog on
 * wider screens, on top of the CDK dialog — focus trap, Escape and scrim tap close, focus returns to the opener. The
 * frame fits the visual viewport, keeps its title and its `tcSheetFooter` actions in view and scrolls only its body;
 * the page behind (every `.tc-page-scroll`) and any sheet underneath hold still while it is open.
 */
@Injectable({ providedIn: 'root' })
export class Sheet {
  private readonly dialog = inject(Dialog);
  private readonly overlay = inject(Overlay);
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly document = inject(DOCUMENT);
  private readonly scrollLocks = new SheetScrollLocks(this.document.documentElement);

  constructor() {
    inject(OpenSheets).attach(() => this.closeAll());
    this.dropOrphanedHistoryMark();
  }

  /**
   * A reload while a sheet held its history entry leaves that entry marked, with no sheet to own it (#1323 slice 3b).
   * The kit starts with no sheet open, so any mark found now is such an orphan: it is replaced away, so no later sheet
   * or Back handler takes the entry for a sheet's. The entry itself stays; a page cannot remove history entries.
   */
  private dropOrphanedHistoryMark(): void {
    const history = this.document.defaultView?.history;
    const state: unknown = history?.state;
    if (history === undefined || !isRecord(state) || !(SHEET_HISTORY_KEY in state)) {
      return;
    }
    const rest: Record<string, unknown> = { ...state };
    delete rest[SHEET_HISTORY_KEY];
    history.replaceState(rest, '');
  }

  open<R = unknown, D = unknown>(content: ComponentType<unknown>, options: SheetOptions<D>): DialogRef<R> {
    const presentation = this.breakpoints.isMatched(BREAKPOINTS.phone) ? 'sheet' : 'dialog';
    const isFull = options.size === 'full';
    const frame: SheetFrame = {
      title: isSignal(options.title) ? options.title : signal(options.title).asReadonly(),
      titleId: `tc-sheet-title-${nextSheetId++}`,
      presentation,
      size: options.size ?? 'default',
      subtitle: subtitleOf(options.subtitle),
      subtitleId: `tc-sheet-subtitle-${nextSheetId++}`,
      headAction: options.headAction === true && presentation === 'sheet',
    };
    const position = this.overlay.position().global().centerHorizontally();
    // One footer slot per sheet, shared by the frame (which renders it) and the content (which fills it).
    const footer = new SheetFooterSlot();
    const closeGuard = new SheetCloseGuard();
    const sizes = frame.size === 'default' ? [] : [frame.size];
    const widths = !isFull && (options.width === 'wide' || options.width === 'task') ? [options.width] : [];
    const panelOf = (panel: string, modifiers: readonly string[]): string[] => [
      panel,
      ...modifiers.map((modifier) => `${panel}--${modifier}`),
    ];

    const ref = this.dialog.open<R, D, unknown>(content, {
      data: options.data ?? null,
      // A sheet with its own history entry decides what Back means itself (`holdHistoryEntry`).
      closeOnNavigation: options.historyEntry !== true,
      role: options.role ?? 'dialog',
      ariaModal: true,
      ariaLabelledBy: frame.subtitle === null ? frame.titleId : `${frame.titleId} ${frame.subtitleId}`,
      ariaDescribedBy: options.describedBy ?? null,
      autoFocus: options.autoFocus ?? '.tc-sheet__title',
      restoreFocus: true,
      hasBackdrop: true,
      backdropClass: 'tc-scrim',
      panelClass:
        presentation === 'sheet'
          ? panelOf('tc-sheet-panel', sizes)
          : panelOf('tc-dialog-panel', [...sizes, ...widths]),
      positionStrategy: presentation === 'sheet' ? position.bottom('0') : position.centerVertically(),
      scrollStrategy: new SheetScrollStrategy(this.scrollLocks),
      providers: [
        { provide: SheetFooterSlot, useValue: footer },
        { provide: SheetCloseGuard, useValue: closeGuard },
      ],
      container: {
        type: SheetContainer,
        providers: () => [
          { provide: SHEET_FRAME, useValue: frame },
          { provide: SheetFooterSlot, useValue: footer },
          { provide: SheetCloseGuard, useValue: closeGuard },
        ],
      },
    });
    if (options.historyEntry === true) {
      this.holdHistoryEntry(ref, closeGuard);
    }
    return ref;
  }

  /**
   * Pushes an entry with the page's own URL and state (the router sees no navigation), marked as this sheet's. Back
   * pops it: the close guard decides, and while the sheet stays open the entry goes back. A close by any other way
   * pops the entry itself — unless the app navigated meanwhile, when the entry on top is no longer the sheet's.
   */
  private holdHistoryEntry<R>(ref: DialogRef<R>, closeGuard: SheetCloseGuard): void {
    const view = this.document.defaultView;
    if (view === null) {
      return;
    }
    const history = view.history;
    const mark = `tc-sheet-${nextSheetId++}`;
    const push = (): void => {
      const state: unknown = history.state;
      history.pushState({ ...(isRecord(state) ? state : {}), [SHEET_HISTORY_KEY]: mark }, '');
    };
    const onPop = (): void => {
      if (closeGuard.request()) {
        // The guard asks first; the sheet is still open, so it gets its entry back. Its own close pops it later.
        push();
        return;
      }
      view.removeEventListener('popstate', onPop);
      ref.close();
    };
    push();
    view.addEventListener('popstate', onPop);
    ref.closed.subscribe(() => {
      view.removeEventListener('popstate', onPop);
      const state: unknown = history.state;
      if (isRecord(state) && state[SHEET_HISTORY_KEY] === mark) {
        history.back();
      }
    });
  }

  /** Whether any sheet or dialog is open: someone may be in the middle of something a reload would lose (#306). */
  hasOpen(): boolean {
    return this.dialog.openDialogs.length > 0;
  }

  /**
   * Closes every open sheet and dialog, top first, each with no result — also one whose action is still running.
   * For when the screens behind them are gone (an expired session, #367): a sheet left over the page would hide it.
   */
  closeAll(): void {
    this.dialog.closeAll();
  }

  /**
   * Resolves `true` only when the user pressed Confirm and its `action`, if any, succeeded; Escape, the scrim and
   * Cancel give `false`. A failed action keeps the dialog open, so the promise waits for the next answer.
   */
  async confirm(options: ConfirmOptions): Promise<boolean> {
    const messageId = `tc-confirm-message-${nextSheetId++}`;
    const ref = this.open<boolean, ConfirmDialogData>(ConfirmDialog, {
      title: options.title,
      data: { ...options, messageId },
      role: 'alertdialog',
      autoFocus: '.tc-confirm__cancel',
      describedBy: messageId,
    });
    const result = await firstValueFrom(ref.closed);
    return result === true;
  }
}
