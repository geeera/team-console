/**
 * #1145: every control reads `--control-h`, which is 36px on a Mac and the 44px tap target on touch. Only the touch
 * chrome reads `--control-h-touch` directly, so a control that does would be 44px on a Mac again, beside 36px ones.
 */
export interface TouchHeightUse {
  readonly line: number;
  readonly snippet: string;
}

/** The files that may read the touch height directly: the tokens, the phone-only chrome, and the #781 run view. */
export const TOUCH_HEIGHT_ALLOWED: readonly string[] = [
  'libs/console/shared/ui/src/tokens/tokens.css',
  'libs/console/shared/ui/src/styles/base.css',
  'libs/console/shared/ui/src/lib/top-bar/top-bar.css',
  'libs/console/widgets/app-shell/src/lib/app-shell.css',
  'libs/console/widgets/run-view/',
];

const USE = /var\(\s*--control-h-touch\s*\)/g;

export function isTouchHeightAllowed(file: string): boolean {
  return TOUCH_HEIGHT_ALLOWED.some((allowed) =>
    allowed.endsWith('/') ? file.startsWith(allowed) : file === allowed,
  );
}

export function findTouchHeightUses(source: string): TouchHeightUse[] {
  const found: TouchHeightUse[] = [];
  const lines = source.split('\n');
  lines.forEach((text, index) => {
    if (text.match(USE)) {
      found.push({ line: index + 1, snippet: text.trim().slice(0, 80) });
    }
  });
  return found;
}
