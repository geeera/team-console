import { findTouchHeightUses, isTouchHeightAllowed } from './touch-height.ts';

describe('touch height (#1145)', () => {
  it('finds a control that reads the touch height directly, with its line', () => {
    const css =
      '.row {\n  min-height: var(--control-h);\n}\n.button {\n  min-height: var( --control-h-touch );\n}\n';
    expect(findTouchHeightUses(css)).toEqual([{ line: 5, snippet: 'min-height: var( --control-h-touch );' }]);
  });

  it('ignores the density-aware height and the token definition itself', () => {
    expect(
      findTouchHeightUses('a { min-height: var(--control-h); }\n:root { --control-h-touch: 44px; }'),
    ).toEqual([]);
  });

  it('allows the tokens, the touch chrome and the run view only', () => {
    expect(isTouchHeightAllowed('libs/console/shared/ui/src/lib/top-bar/top-bar.css')).toBe(true);
    expect(isTouchHeightAllowed('libs/console/widgets/run-view/src/lib/run-step.ts')).toBe(true);
    expect(isTouchHeightAllowed('libs/console/shared/ui/src/lib/field/field.css')).toBe(false);
    expect(isTouchHeightAllowed('libs/console/widgets/run-view-extra/x.css')).toBe(false);
  });
});
