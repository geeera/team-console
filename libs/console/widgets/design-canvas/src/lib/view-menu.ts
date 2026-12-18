import type { BoardFilter, BoardThemeMode } from '@console/entities/design-board';
import type { MenuSpec } from '@console/shared/ui';

/** What the board shows: which designs stand out (`filter`) and which theme its screens are in. */
export interface CanvasView {
  readonly filter: BoardFilter;
  readonly theme: BoardThemeMode;
}

/** One pick of the «Вид» menu, as its item id says it. */
export type CanvasViewPick =
  | { readonly kind: 'filter'; readonly value: BoardFilter }
  | { readonly kind: 'theme'; readonly value: BoardThemeMode };

/**
 * The phone's «Вид» menu (#1423 S8, UX audit F4): the toolbar's two switches as one radio menu with a group each,
 * so the canvas starts under a one-row header. `words` gives the canvas copy for a key under `canvas.`.
 */
export function viewMenuOf(
  view: CanvasView,
  filters: readonly BoardFilter[],
  themes: readonly BoardThemeMode[],
  words: (key: string, params?: Record<string, unknown>) => string,
  shown: { readonly n: number; readonly total: number },
): MenuSpec {
  return {
    label: words('viewMenu.open'),
    subtitle: words('shown', shown),
    radio: true,
    groups: [
      {
        label: words('filter.legend'),
        items: filters.map((filter) => ({
          id: `filter:${filter}`,
          label: words(`filter.${filter}`),
          checked: view.filter === filter,
        })),
      },
      {
        label: words('theme.legend'),
        items: themes.map((theme) => ({
          id: `theme:${theme}`,
          label: words(`theme.${theme}`),
          checked: view.theme === theme,
        })),
      },
    ],
  };
}

/** The pick a menu item id stands for; `null` for an id the menu never offered. */
export function canvasViewPickOf(
  id: string,
  filters: readonly BoardFilter[],
  themes: readonly BoardThemeMode[],
): CanvasViewPick | null {
  const [kind, value] = id.split(':');
  const filter = filters.find((item) => item === value);
  if (kind === 'filter' && filter !== undefined) {
    return { kind: 'filter', value: filter };
  }
  const theme = themes.find((item) => item === value);
  if (kind === 'theme' && theme !== undefined) {
    return { kind: 'theme', value: theme };
  }
  return null;
}

/** The «Вид» button's words: plain while every design stands out, else the filter in force («Вид · Ждут вас»). */
export function viewButtonLabelOf(
  filter: BoardFilter,
  words: (key: string, params?: Record<string, unknown>) => string,
): string {
  return filter === 'all'
    ? words('viewMenu.open')
    : words('viewMenu.active', { filter: words(`filter.${filter}`) });
}
