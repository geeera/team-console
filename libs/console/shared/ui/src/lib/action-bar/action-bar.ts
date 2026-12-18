import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  forwardRef,
  inject,
  InjectionToken,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, IconButton, type ButtonSize } from '../button/button';
import { Icon, type IconName } from '../icon/icon';
import type { MenuItem, MenuSpec } from '../menu/menu';

/**
 * One action of a `tc-action-bar`: the element it sits on is the action itself (a `tc-button`, a link, or a component
 * whose first button or link is the action). `tcAction` is its name in the «Ещё» menu, already translated, so a
 * shortcut hint inside the button never reaches the menu. A `pinned` action never moves into the menu.
 * `tcActionAttention` is what the action has to say while it is folded (unread items, say), already translated: the
 * compact «Ещё» then shows a dot and adds it to its accessible name, so folding never hides that something waits.
 */
@Directive({ selector: '[tcAction]' })
export class ActionBarItem {
  readonly label = input.required<string>({ alias: 'tcAction' });
  readonly icon = input<IconName | null>(null, { alias: 'tcActionIcon' });
  readonly pinned = input(false, { alias: 'tcActionPinned', transform: booleanAttribute });
  readonly attention = input<string | null>(null, { alias: 'tcActionAttention' });
  readonly element: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    // An action rendered from another component's template (a screen's top-bar actions, #1423 S8) is not this bar's
    // content, so no content query sees it; it joins the bar through the injector its outlet was given instead.
    const bar = inject(ACTION_BAR, { optional: true });
    if (bar !== null) {
      inject(DestroyRef).onDestroy(bar.register(this));
    }
  }

  /**
   * The boxes the action takes in the row. A component host with `display: contents` (the new-task button) has no
   * box of its own, so its children stand in for it.
   */
  boxes(): readonly HTMLElement[] {
    if (getComputedStyle(this.element).display !== 'contents') {
      return [this.element];
    }
    return [...this.element.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  }

  /** Its width in the row: from the left of its first box to the right of its last. */
  width(): number {
    const rects = this.boxes()
      .map((box) => box.getBoundingClientRect())
      .filter((rect) => rect.width > 0);
    if (rects.length <= 1) {
      return rects[0]?.width ?? 0;
    }
    return Math.max(...rects.map((rect) => rect.right)) - Math.min(...rects.map((rect) => rect.left));
  }

  /** Does what a press on the action does: its own click, or its first button or link's. */
  activate(): void {
    this.target()?.click();
  }

  /**
   * Why the action cannot be pressed now, as its button says it: `disabled`, `aria-disabled` (with the visible reason
   * it points at through `aria-describedby`, else `unavailable`), or `aria-busy` (`busy`). `null` while it can be.
   */
  blocked(): { readonly kind: 'unavailable' | 'busy'; readonly reason: string | null } | null {
    const target = this.target();
    if (target === null) {
      return null;
    }
    if (target.getAttribute('aria-busy') === 'true') {
      return { kind: 'busy', reason: null };
    }
    const isDisabled =
      (target instanceof HTMLButtonElement && target.disabled) ||
      target.getAttribute('aria-disabled') === 'true';
    if (!isDisabled) {
      return null;
    }
    const reason = (target.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .flatMap((id) => {
        const text = id === '' ? '' : (target.ownerDocument.getElementById(id)?.textContent ?? '');
        return text.trim() === '' ? [] : [text.replace(/\s+/g, ' ').trim()];
      })
      .join(' ');
    return { kind: 'unavailable', reason: reason === '' ? null : reason };
  }

  private target(): HTMLElement | null {
    return this.element.matches('button, a')
      ? this.element
      : this.element.querySelector<HTMLElement>('button, a');
  }
}

/** The bar an action joins when it sits in a template rendered into the bar from elsewhere (see `ActionBar.register`). */
export const ACTION_BAR = new InjectionToken<Pick<ActionBar, 'register'>>('ActionBar');

/** Actions in the order they stand in the row, whichever way they joined it (a template outlet may sit between two). */
export function inDocumentOrder<T extends { readonly element: Node }>(items: readonly T[]): readonly T[] {
  return [...new Set(items)].sort((a, b) =>
    a.element === b.element
      ? 0
      : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  );
}

/**
 * Which actions move into «Ещё» (#1423 O8) so the rest fit `available` px on one row: unpinned ones in DOM order,
 * the first first, until the row plus the «Ещё» button fits. Empty when everything fits as it is. Pinned actions
 * stay, even when they alone do not fit (the row then wraps, which is the bar's last resort) — unless `foldsPinned`:
 * then, once every unpinned action is in «Ещё», the pinned ones follow from the last, so the first one stays longest.
 */
export function actionsToCollapse(
  widths: readonly number[],
  pinned: readonly boolean[],
  gap: number,
  moreWidth: number,
  available: number,
  foldsPinned = false,
): readonly number[] {
  const rowOf = (items: readonly number[]): number =>
    items.reduce((sum, width) => sum + width, 0) + gap * Math.max(items.length - 1, 0);
  // Half a pixel of slack: layout widths are fractional.
  if (rowOf(widths) <= available + 0.5) {
    return [];
  }
  const collapsed: number[] = [];
  let used = rowOf(widths) + gap + moreWidth;
  for (let index = 0; index < widths.length && used > available + 0.5; index++) {
    if (pinned[index] === true) {
      continue;
    }
    collapsed.push(index);
    used -= (widths[index] ?? 0) + gap;
  }
  for (let index = widths.length - 1; foldsPinned && index >= 0 && used > available + 0.5; index--) {
    if (pinned[index] !== true) {
      continue;
    }
    collapsed.push(index);
    used -= (widths[index] ?? 0) + gap;
  }
  return collapsed.sort((a, b) => a - b);
}

/**
 * A page header's actions on one row (#1423 O8, B3): when they no longer fit beside the title, the first unpinned
 * ones move into an «Ещё» menu (the kit `Menu`: a popover on a Mac, a sheet on the phone) instead of wrapping onto a
 * second row. A picked item presses the hidden action itself, so its handler, dialog and focus return stay its own.
 * The bar takes the room its parent leaves it (`flex: 1 1 0`) and measures it; `collapse=false` turns the menu off
 * and lets the actions wrap (the phone's pattern). `compact` draws «Ещё» as an icon button (the phone's top bar).
 *
 * An action may also come from a template the bar renders through an outlet (`ngTemplateOutletInjector` set to
 * `bar.outletInjector`): it then joins by DI, and the row is measured in document order across both kinds.
 *
 * ```html
 * <tc-action-bar>
 *   <a tc-button [tcAction]="t('analytics')" tcActionIcon="chart" routerLink="…">…</a>
 *   <button tc-button type="button" [tcAction]="t('find')" (click)="find()">…</button>
 *   <button tc-button variant="primary" type="button" [tcAction]="t('create')" tcActionPinned (click)="create()">…</button>
 * </tc-action-bar>
 * ```
 */
@Component({
  selector: 'tc-action-bar',
  imports: [Button, Icon, IconButton, TranslocoPipe],
  template: `
    <ng-content />
    @if (compact()) {
      <button
        #more
        tc-icon-button
        type="button"
        class="tc-action-bar__more"
        data-testid="action-bar-more"
        aria-haspopup="menu"
        [dot]="attention() !== null"
        [attr.aria-label]="
          attention() === null
            ? ('ui.moreActions' | transloco)
            : ('ui.moreActionsAttention' | transloco: { attention: attention() })
        "
        [attr.aria-expanded]="isOpen() ? 'true' : 'false'"
        (click)="openMore()"
      >
        <tc-icon name="more" size="lg" />
      </button>
    } @else {
      <button
        #more
        tc-button
        type="button"
        class="tc-action-bar__more"
        data-testid="action-bar-more"
        aria-haspopup="menu"
        [size]="size()"
        [attr.aria-expanded]="isOpen() ? 'true' : 'false'"
        (click)="openMore()"
      >
        <tc-icon name="more" size="sm" />
        {{ 'ui.more' | transloco }}
      </button>
    }
  `,
  providers: [{ provide: ACTION_BAR, useExisting: forwardRef(() => ActionBar) }],
  styleUrl: './action-bar.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-action-bar',
    '[attr.data-collapsed]': 'collapsedCount()',
  },
})
export class ActionBar {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly hostInjector = inject(Injector);
  private readonly transloco = inject(TranslocoService);

  /** Moves actions into «Ещё» instead of wrapping; off, the actions wrap and «Ещё» never shows. */
  readonly collapse = input(true, { transform: booleanAttribute });
  /** The «Ещё» button's size: the region's one button size (V2), the same as the actions beside it. */
  readonly size = input<ButtonSize>('md');
  /** «Ещё» as an icon button, for a row of icon buttons (the phone's top bar, #1423 S8). */
  readonly compact = input(false, { transform: booleanAttribute });
  /**
   * Pinned actions fold too, last first, once the unpinned ones are all in «Ещё» and the row still does not fit: for a
   * bar whose neighbour must not be cut (the phone top bar's project name, #1423 S9a), rather than wrap.
   */
  readonly foldPinned = input(false, { transform: booleanAttribute });

  /**
   * The `ngTemplateOutletInjector` for a template rendered inside the bar from another component's view: it holds
   * `ACTION_BAR` alone and no parent, so every other token the template's nodes ask for still comes from where the
   * template was declared (a store its page provides), never from the bar's side.
   */
  readonly outletInjector: Injector = Injector.create({
    providers: [{ provide: ACTION_BAR, useValue: this }],
  });

  private readonly content = contentChildren(ActionBarItem, { descendants: true });
  private readonly registered = signal<readonly ActionBarItem[]>([]);
  private readonly items = computed(() => [...this.content(), ...this.registered()]);
  private readonly more = viewChild.required('more', { read: ElementRef<HTMLElement> });
  /** The actions shown only in «Ещё» now, in DOM order. */
  private readonly collapsed = signal<readonly ActionBarItem[]>([]);
  protected readonly collapsedCount = signal(0);
  /** What the folded actions have to say (`tcActionAttention`), joined; `null` while none says anything. */
  protected readonly attention = computed(() => {
    const said = this.collapsed().flatMap((item) => {
      const text = item.attention();
      return text === null || text === '' ? [] : [text];
    });
    return said.length === 0 ? null : said.join(', ');
  });
  protected readonly isOpen = signal(false);
  private sizes: ResizeObserver | null = null;
  /** Measuring waits for the first render: before it the row has no layout and «Ещё» is not in the view yet. */
  private isRendered = false;

  constructor() {
    afterNextRender(() => {
      this.isRendered = true;
      if (typeof ResizeObserver !== 'undefined') {
        this.sizes = new ResizeObserver(() => this.measure());
        this.watch();
      }
      this.measure();
    });
    // New or removed actions: watch them and measure again. A relabelled one (a loading spinner, another language)
    // changes its own size, which the observer sees.
    effect(() => {
      this.items();
      this.collapse();
      this.foldPinned();
      untracked(() => {
        if (this.isRendered) {
          this.watch();
          this.measure();
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.sizes?.disconnect());
  }

  /** Adds an action rendered here from another view; the returned function takes it out again. */
  register(item: ActionBarItem): () => void {
    this.registered.update((items) => [...items, item]);
    return () => this.registered.update((items) => items.filter((other) => other !== item));
  }

  /** Lays the row out again: every action shown to read its own width, then the ones that do not fit hidden. */
  measure(): void {
    const items = inDocumentOrder(this.items());
    const more = this.more().nativeElement;
    items.forEach((item) => item.element.style.removeProperty('display'));
    more.style.removeProperty('display');
    let collapsed: readonly ActionBarItem[] = [];
    if (this.collapse()) {
      const row = getComputedStyle(this.host);
      const gap = parseFloat(row.columnGap) || 0;
      const indexes = actionsToCollapse(
        items.map((item) => item.width()),
        items.map((item) => item.pinned()),
        gap,
        more.getBoundingClientRect().width,
        this.host.clientWidth,
        this.foldPinned(),
      );
      collapsed = indexes.flatMap((index) => items[index] ?? []);
    }
    collapsed.forEach((item) => item.element.style.setProperty('display', 'none'));
    if (collapsed.length === 0) {
      more.style.setProperty('display', 'none');
    }
    this.collapsed.set(collapsed);
    this.collapsedCount.set(collapsed.length);
  }

  protected async openMore(): Promise<void> {
    const collapsed = this.collapsed();
    if (this.isOpen() || collapsed.length === 0) {
      return;
    }
    const label = this.transloco.translate('ui.moreActions');
    const spec: MenuSpec = {
      label,
      groups: [
        {
          items: collapsed.map((item, index): MenuItem => {
            const icon = item.icon();
            // A hidden action that is off or busy stays off in the menu, saying why, instead of doing nothing.
            const blocked = item.blocked();
            const off: string | undefined =
              blocked === null
                ? undefined
                : (blocked.reason ??
                  this.transloco.translate<string>(
                    blocked.kind === 'busy' ? 'ui.actionBusy' : 'ui.actionUnavailable',
                  ));
            return {
              id: String(index),
              label: item.label(),
              ...(icon === null ? {} : { icon }),
              ...(off === undefined ? {} : { off }),
            };
          }),
        },
      ],
    };
    this.isOpen.set(true);
    try {
      // Loaded on the first press: the shell's top bar is a bar too, and the menu's overlay and sheet would otherwise
      // land in the app's initial bundle (#123).
      const { Menu } = await import('../menu/menu');
      const picked = await this.hostInjector.get(Menu).open(this.more().nativeElement, spec);
      const item = picked === null ? undefined : collapsed[Number(picked)];
      if (item !== undefined && item.blocked() === null) {
        item.activate();
      }
    } finally {
      this.isOpen.set(false);
    }
  }

  private watch(): void {
    const sizes = this.sizes;
    if (sizes === null) {
      return;
    }
    sizes.disconnect();
    sizes.observe(this.host);
    inDocumentOrder(this.items()).forEach((item) => item.boxes().forEach((box) => sizes.observe(box)));
  }
}
