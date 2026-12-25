import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { globSync } from 'node:fs';
import { findGridsWithoutColumns, gridBaselineRaises, gridFilesOverBaseline } from './grid-columns.ts';
import { findLineGrids } from './line-grids.ts';
import { controlReplacementOf, findNativeControls, isKitPrimitive } from './native-controls.ts';
import { findNativePickers, kitReplacementOf } from './native-pickers.ts';
import { extractInlineStyles, findRawValues } from './raw-values.ts';
import { findTouchHeightUses, isTouchHeightAllowed } from './touch-height.ts';

/**
 * Fails when a console stylesheet — or an inline `style="…"`/`styles: [...]` — uses a raw
 * colour, length, duration or z-index instead of a Paper Desk token. Runs as the `lint` target
 * of this project, so `nx run-many -t lint` (the contract command and CI) includes it. It also fails on a native
 * date or time input (#307): the console's date field is the kit's `DatePicker`; on a native select (#1423), and on a
 * native checkbox, radio or number input the kit does not wrap (#1423 S7, `native-controls.ts`). And on a `display: grid` rule with
 * no `grid-template-columns` (#839), beyond the files in `grid-columns-baseline.json` that predate the rule: a file may
 * not get more such rules than its baseline count. And on a line grid drawn behind content (#1641, `line-grids.ts`).
 *
 *   node tools/design-lint/src/cli.ts [workspace root]
 */
const root = resolve(process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? '.');

/** Every stylesheet the console app, the design renderer (#780) and their libs ship; the tokens file is the one place raw values belong. */
const STYLE_GLOBS = [
  'libs/console/**/*.css',
  'apps/console/src/**/*.css',
  'apps/design-renderer/src/**/*.css',
];
/** Templates and components that may carry inline styles instead of a stylesheet (#78). */
const INLINE_STYLE_GLOBS = [
  'libs/console/**/*.ts',
  'libs/console/**/*.html',
  'apps/console/src/**/*.ts',
  'apps/console/src/**/*.html',
  'apps/design-renderer/src/**/*.ts',
  'apps/design-renderer/src/**/*.html',
];
const EXCLUDED = ['node_modules', '/dist/'];
const TOKENS_FILE = 'libs/console/shared/ui/src/tokens/tokens.css';

const styleFiles = STYLE_GLOBS.flatMap((pattern) => globSync(pattern, { cwd: root }))
  .filter((file) => !EXCLUDED.some((part) => file.includes(part)))
  .sort();
const inlineStyleFiles = INLINE_STYLE_GLOBS.flatMap((pattern) => globSync(pattern, { cwd: root }))
  .filter((file) => !EXCLUDED.some((part) => file.includes(part)))
  .sort();

let failures = 0;
/** Per file: its grid findings as report lines. The baseline lists the files that predate the rule (#839). */
const gridFindings = new Map<string, string[]>();
const GRID_BASELINE_FILE = resolve(import.meta.dirname, '../grid-columns-baseline.json');
const reportGrid = (file: string, line: number, selector: string, suffix = ''): void => {
  const lines = gridFindings.get(file) ?? [];
  lines.push(`${file}:${line}  display: grid without grid-template-columns  in "${selector}"${suffix}`);
  gridFindings.set(file, lines);
};
let stylesheetsChecked = 0;

for (const file of styleFiles) {
  const css = readFileSync(resolve(root, file), 'utf8');
  const isTokens = file === TOKENS_FILE;
  const findings = findRawValues(css, { allowTokenDefinitions: isTokens });
  stylesheetsChecked += 1;
  for (const grid of findGridsWithoutColumns(css)) {
    reportGrid(file, grid.line, grid.selector);
  }
  for (const finding of findings) {
    failures += 1;
    console.error(
      `${relative(root, resolve(root, file))}:${finding.line}  raw ${finding.kind} ${finding.value}  in "${finding.declaration}"`,
    );
  }
}

let touchHeights = 0;
for (const file of [...styleFiles, ...inlineStyleFiles]) {
  if (isTouchHeightAllowed(file)) {
    continue;
  }
  for (const use of findTouchHeightUses(readFileSync(resolve(root, file), 'utf8'))) {
    touchHeights += 1;
    console.error(
      `${relative(root, resolve(root, file))}:${use.line}  --control-h-touch in a control  "${use.snippet}"; use --control-h (#1145)`,
    );
  }
}

let lineGrids = 0;
for (const file of [...styleFiles, ...inlineStyleFiles.filter((name) => !name.endsWith('.spec.ts'))]) {
  for (const grid of findLineGrids(readFileSync(resolve(root, file), 'utf8'))) {
    lineGrids += 1;
    console.error(
      `${relative(root, resolve(root, file))}:${grid.line}  line grid behind content  "${grid.snippet}"`,
    );
  }
}

let nativePickers = 0;
let nativeControls = 0;

for (const file of inlineStyleFiles) {
  const source = readFileSync(resolve(root, file), 'utf8');
  for (const picker of findNativePickers(source)) {
    nativePickers += 1;
    const what = picker.type === 'select' ? 'native select' : `native ${picker.type} input`;
    console.error(
      `${relative(root, resolve(root, file))}:${picker.line}  ${what}  "${picker.snippet}"; use ${kitReplacementOf(picker.type)} (@console/shared/ui)`,
    );
  }
  // Specs build throwaway hosts; what ships is a template, a component or a story.
  if (!file.endsWith('.spec.ts') && !isKitPrimitive(file)) {
    for (const control of findNativeControls(source)) {
      nativeControls += 1;
      const what = control.kind === 'inputmode' ? 'numeric text input' : `native ${control.kind} input`;
      console.error(
        `${relative(root, resolve(root, file))}:${control.line}  ${what}  "${control.snippet}"; use ${controlReplacementOf(control.kind)} (@console/shared/ui), or mark it <!-- native-control-ok: <why> -->`,
      );
    }
  }
  for (const block of extractInlineStyles(source)) {
    stylesheetsChecked += 1;
    for (const grid of findGridsWithoutColumns(block.css)) {
      reportGrid(file, block.startLine + grid.line - 1, grid.selector, ' (inline style)');
    }
    for (const finding of findRawValues(block.css)) {
      failures += 1;
      const line = block.startLine + finding.line - 1;
      console.error(
        `${relative(root, resolve(root, file))}:${line}  raw ${finding.kind} ${finding.value}  in "${finding.declaration}" (inline style)`,
      );
    }
  }
}

if (nativePickers > 0) {
  console.error(
    `\ndesign-lint: ${nativePickers} native select or date/time input(s); the console uses the kit's Select and DatePicker.`,
  );
}
if (nativeControls > 0) {
  console.error(
    `\ndesign-lint: ${nativeControls} native checkbox, radio or number input(s) the kit does not draw (#1423 S7).`,
  );
}

if (failures > 0) {
  console.error(
    `\ndesign-lint: ${failures} raw value(s) in ${stylesheetsChecked} stylesheet(s); use the tokens in ${TOKENS_FILE}.`,
  );
}
const gridCounts = Object.fromEntries(
  [...gridFindings]
    .map(([file, lines]) => [file, lines.length] as const)
    .sort(([a], [b]) => a.localeCompare(b)),
);
if (process.argv.includes('--write-grid-baseline')) {
  writeFileSync(GRID_BASELINE_FILE, `${JSON.stringify(gridCounts, null, 2)}\n`);
  console.log(`design-lint: wrote ${GRID_BASELINE_FILE}`);
  process.exit(0);
}
const gridBaseline = JSON.parse(readFileSync(GRID_BASELINE_FILE, 'utf8')) as Record<string, number>;
const gridOver = gridFilesOverBaseline(gridCounts, gridBaseline);
for (const file of gridOver) {
  for (const line of gridFindings.get(file) ?? []) {
    console.error(line);
  }
}
if (gridOver.length > 0) {
  console.error(
    `\ndesign-lint: more display: grid rule(s) without grid-template-columns than the baseline allows in ${gridOver.length} file(s) (an implicit auto track overflows, #839); set the columns, e.g. minmax(0, 1fr), or add "grid-columns-ok: <why>" inside the rule.`,
  );
}
/**
 * The baseline may only shrink: compare it with the one at the base commit. CI exports NX_BASE (the PR's merge-base,
 * or the previous commit on a push), see ci.yml. Without a base (a local run) the check is skipped.
 */
const readBaselineAt = (ref: string): Record<string, number> | undefined => {
  const path = relative(root, GRID_BASELINE_FILE);
  try {
    const raw = execFileSync('git', ['show', `${ref}:${path}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(raw) as Record<string, number>;
  } catch (error) {
    // The file is new at this commit (the rule's first PR): nothing to compare with. Anything else is a real failure.
    if (
      error instanceof Error &&
      /exists on disk, but not in|does not exist in|path .* does not exist/.test(error.message)
    ) {
      return undefined;
    }
    throw error;
  }
};
const baseRef = process.env['NX_BASE']?.trim();
const gridRaised = baseRef ? gridBaselineRaises(gridBaseline, readBaselineAt(baseRef) ?? gridBaseline) : [];
if (gridRaised.length > 0) {
  console.error(
    `\ndesign-lint: grid-columns-baseline.json raises the count for ${gridRaised.join(', ')} compared with ${baseRef}. The baseline may only shrink; set the columns instead, or add "grid-columns-ok: <why>" inside the rule.`,
  );
}
const gridFixed = Object.keys(gridBaseline).filter(
  (file) => (gridCounts[file] ?? 0) < (gridBaseline[file] ?? 0),
);
if (gridFixed.length > 0) {
  console.log(
    `design-lint: ${gridFixed.length} file(s) are below their grid baseline; lower it with --write-grid-baseline.`,
  );
}
if (touchHeights > 0) {
  console.error(
    `\ndesign-lint: ${touchHeights} control(s) read --control-h-touch; controls read --control-h, which is 44px on touch already.`,
  );
}
if (lineGrids > 0) {
  console.error(
    `\ndesign-lint: ${lineGrids} line grid(s) behind content; text reads on a plain surface (#1641).`,
  );
}
if (
  failures > 0 ||
  lineGrids > 0 ||
  nativePickers > 0 ||
  nativeControls > 0 ||
  touchHeights > 0 ||
  gridOver.length > 0 ||
  gridRaised.length > 0
) {
  process.exit(1);
}
console.log(
  `design-lint: ${stylesheetsChecked} stylesheet(s) use tokens only; no native selects, date/time, checkbox, radio or number inputs; no new implicit grid columns; no line grids.`,
);
