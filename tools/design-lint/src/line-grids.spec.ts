import { findLineGrids } from './line-grids';

const lines = (source: string) => findLineGrids(source).map((found) => found.line);

describe('findLineGrids', () => {
  it('flags the page grid and the canvas grid the console used to draw', () => {
    const css = `
.page::before {
  background-image:
    linear-gradient(var(--pult-grid) var(--border-w), transparent var(--border-w)),
    linear-gradient(90deg, var(--night-border) 1px, transparent 1px);
}`;
    expect(lines(css)).toEqual([4, 5]);
  });

  it('flags a mixed colour, a repeating gradient and one split over lines', () => {
    expect(
      lines(
        'a { background: linear-gradient(color-mix(in oklab, var(--text) 6%, transparent) 1px, transparent 1px); }',
      ),
    ).toEqual([1]);
    expect(
      lines(`a {
  background: repeating-linear-gradient(
    to right,
    var(--border) 0 1px,
    transparent 1px 40px
  );
}`),
    ).toEqual([2]);
  });

  it('flags a grid in an inline style of a component', () => {
    expect(lines("const s = { background: 'linear-gradient(0deg, #ddd 1px, transparent 0)' };")).toEqual([1]);
  });

  it('passes a state hatch, a fade, a folded corner and a mask', () => {
    const css = `
      a { background: repeating-linear-gradient(45deg, var(--warning-soft) 0 var(--border-w-strong), transparent var(--border-w-strong) var(--space-1)); }
      b { background: linear-gradient(transparent, var(--night-border), transparent); }
      c { background: linear-gradient(135deg, var(--bg-sunken) 50%, transparent 50%); }
      d { mask-image: linear-gradient(to right, var(--bg) calc(100% - var(--space-8)), transparent); }
    `;
    expect(findLineGrids(css)).toEqual([]);
  });
});
