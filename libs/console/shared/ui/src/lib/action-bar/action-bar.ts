import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  contentChildren,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, type ButtonSize } from '../button/button';
import { Icon, type IconName } from '../icon/icon';
import { Menu, type MenuItem, type MenuSpec } from '../menu/menu';

/**
 * One action of a `tc-action-bar`: the element it sits on is the action itself (a `tc-button`, a link, or a component
 * whose first button or link is the action). `tcAction` is its name in the «Ещё» menu, already translated, so a
 * shortcut hint inside the button never reaches the menu. A `pinned` action never moves into the menu.
 */
@Directive({ selector: '[tcAction]' })
export class ActionBarItem {
  readonly label = input.required<string>({ alias: 'tcAction' });
  readonly icon = input<IconName | null>(null, { alias: 'tcActionIcon' });
  readonly pinned = input(false, { alias: 'tcActionPinned', transform: booleanAttribute });
  readonly element: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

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

/**
 * Which actions move into «Ещё» (#1423 O8) so the rest fit `available` px on one row: unpinned ones in DOM order,
 * the first first, until the row plus the «Ещё» button fits. Empty when everything fits as it is. Pinned actions
 * always stay, even when they alone do not fit (the row then wraps, which is the bar's last resort).
 */
export function actionsToCollapse(
  widths: readonly number[],
  pinned: readonly boolean[],
  gap: number,
  moreWidth: number,
  available: number,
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
  return collapsed;
}

/**
 * A page header's actions on one row (#1423 O8, B3): when they no longer fit beside the title, the first unpinned
 * ones move into an «Ещё» menu (the kit `Menu`: a popover on a Mac, a sheet on the phone) instead of wrapping onto a
 * second row. A picked item presses the hidden action itself, so its handler, dialog and focus return stay its own.
 * The bar takes the room its parent leaves it (`flex: 1 1 0`) and measures it; `collapse=false` turns the menu off
 * and lets the actions wrap (the phone's pattern).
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
  imports: [Button, Icon, TranslocoPipe],
  template: `
    <ng-content />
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
  `,
  styleUrl: './action-bar.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-action-bar',
    '[attr.data-collapsed]': 'collapsedCount()',
  },
})
export class ActionBar {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly menus = inject(Menu);
  private readonly transloco = inject(TranslocoService);

  /** Moves actions into «Ещё» instead of wrapping; off, the actions wrap and «Ещё» never shows. */
  readonly collapse = input(true, { transform: booleanAttribute });
  /** The «Ещё» button's size: the region's one button size (V2), the same as the actions beside it. */
  readonly size = input<ButtonSize>('md');

  private readonly items = contentChildren(ActionBarItem, { descendants: true });
  private readonly more = viewChild.required('more', { read: ElementRef<HTMLElement> });
  /** The actions shown only in «Ещё» now, in DOM order. */
  private readonly collapsed = signal<readonly ActionBarItem[]>([]);
  protected readonly collapsedCount = signal(0);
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
      untracked(() => {
        if (this.isRendered) {
          this.watch();
          this.measure();
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.sizes?.disconnect());
  }

  /** Lays the row out again: every action shown to read its own width, then the ones that do not fit hidden. */
  measure(): void {
    const items = this.items();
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
      const picked = await this.menus.open(this.more().nativeElement, spec);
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
    this.items().forEach((item) => item.boxes().forEach((box) => sizes.observe(box)));
  }
}
