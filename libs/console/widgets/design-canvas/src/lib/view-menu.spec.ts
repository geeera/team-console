import type { BoardFilter, BoardThemeMode } from '@console/entities/design-board';
import { canvasViewPickOf, viewButtonLabelOf, viewMenuOf } from './view-menu';

const FILTERS: readonly BoardFilter[] = ['all', 'waiting', 'inWork', 'merged'];
const THEMES: readonly BoardThemeMode[] = ['light', 'dark', 'both'];
const words = (key: string, params: Record<string, unknown> = {}): string =>
  Object.keys(params).length === 0 ? key : `${key}(${JSON.stringify(params)})`;

describe('viewMenuOf', () => {
  it('offers both switches as radio groups with the current choices checked and the count as its subtitle', () => {
    const spec = viewMenuOf({ filter: 'waiting', theme: 'dark' }, FILTERS, THEMES, words, {
      n: 2,
      total: 12,
    });

    expect(spec.radio).toBe(true);
    expect(spec.label).toBe('viewMenu.open');
    expect(spec.subtitle).toBe('shown({"n":2,"total":12})');
    expect(spec.groups.map((group) => group.label)).toEqual(['filter.legend', 'theme.legend']);
    expect(spec.groups[0]?.items.map((item) => [item.id, item.checked])).toEqual([
      ['filter:all', false],
      ['filter:waiting', true],
      ['filter:inWork', false],
      ['filter:merged', false],
    ]);
    expect(spec.groups[1]?.items.filter((item) => item.checked).map((item) => item.id)).toEqual([
      'theme:dark',
    ]);
  });
});

describe('canvasViewPickOf', () => {
  it('reads a filter or a theme from the item id', () => {
    expect(canvasViewPickOf('filter:merged', FILTERS, THEMES)).toEqual({ kind: 'filter', value: 'merged' });
    expect(canvasViewPickOf('theme:both', FILTERS, THEMES)).toEqual({ kind: 'theme', value: 'both' });
  });

  it('refuses an id the menu never offered', () => {
    expect(canvasViewPickOf('filter:dark', FILTERS, THEMES)).toBeNull();
    expect(canvasViewPickOf('theme:all', FILTERS, THEMES)).toBeNull();
    expect(canvasViewPickOf('zoom:2', FILTERS, THEMES)).toBeNull();
    expect(canvasViewPickOf('', FILTERS, THEMES)).toBeNull();
  });
});

describe('viewButtonLabelOf', () => {
  it('stays plain while every design stands out and names the filter in force otherwise', () => {
    expect(viewButtonLabelOf('all', words)).toBe('viewMenu.open');
    expect(viewButtonLabelOf('inWork', words)).toBe('viewMenu.active({"filter":"filter.inWork"})');
  });
});
