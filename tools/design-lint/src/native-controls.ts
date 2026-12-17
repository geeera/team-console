/**
 * Finds native form controls the browser draws (#1423 S7): a checkbox or radio outside a kit row that draws it, a
 * native number input with its spinner arrows, and a text input made numeric by hand (`inputmode`). Each looks like
 * the OS rather than Paper Desk — another height, edge and font, different on iOS — and the kit has the control:
 * `Switch`, `Choice`/`CheckRow`, `SegmentedRadio`, `ToggleChip`, `NumberInput`. Native `<select>` and date/time
 * inputs are `native-pickers.ts`.
 *
 * Passes, precisely:
 * - a checkbox or radio inside `<label tc-choice>` or `<label tc-segment>`: the kit row puts its own glyph or segment
 *   on the native input, which stays for semantics and the keyboard;
 * - the kit primitives themselves (`isKitPrimitive`): they are where a native input is wrapped;
 * - one element after a `<!-- native-control-ok: <why> -->` comment (only whitespace between), with a reason.
 */
export interface NativeControl {
  readonly line: number;
  readonly kind: NativeControlKind;
  readonly snippet: string;
}

export type NativeControlKind = 'checkbox' | 'radio' | 'number' | 'inputmode';

/** An `<input …>` opening tag; `>` inside a quoted binding (`(change)="a > b"`) does not end it. */
const INPUT_TAG = /<input\b(?:[^>"']|"[^"]*"|'[^']*')*>?/gi;
const STATIC_TYPE = /(?:^|\s)type\s*=\s*(["'])\s*(checkbox|radio|number)\s*\1/i;
const BOUND_TYPE = /\[(?:attr\.)?type\]\s*=\s*(["'])\s*['"`](checkbox|radio|number)['"`]\s*\1/i;
const NUMERIC_MODE = /(?:^|\s)inputmode\s*=\s*(["'])\s*(numeric|decimal)\s*\1/i;
/** The kit rows that draw a native checkbox or radio themselves. */
const KIT_ROW = /\btc-(?:choice|segment)\b/;
const ALLOW = /<!--\s*native-control-ok\s*:\s*\S[^>]*?-->\s*$/;

/** The kit's own primitives (not their stories): the one place a native control is wrapped. */
export function isKitPrimitive(file: string): boolean {
  return /(^|\/)libs\/console\/shared\/ui\/src\/lib\//.test(file) && !file.endsWith('.stories.ts');
}

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

/** Whether the tag at `index` sits inside a `<label>` that is a kit row (`tc-choice`, `tc-segment`). */
function isInKitRow(source: string, index: number): boolean {
  const before = source.slice(0, index);
  const open = before.lastIndexOf('<label');
  if (open < 0 || before.lastIndexOf('</label') > open) {
    return false;
  }
  const end = before.indexOf('>', open);
  const openTag = before.slice(open, end < 0 ? undefined : end);
  return KIT_ROW.test(openTag);
}

function kindOf(tag: string): NativeControlKind | null {
  const typed = STATIC_TYPE.exec(tag) ?? BOUND_TYPE.exec(tag);
  if (typed?.[2]) {
    return typed[2].toLowerCase() as NativeControlKind;
  }
  return NUMERIC_MODE.test(tag) ? 'inputmode' : null;
}

export function findNativeControls(source: string): NativeControl[] {
  const found: NativeControl[] = [];
  for (const match of source.matchAll(INPUT_TAG)) {
    const kind = kindOf(match[0]);
    if (kind === null) {
      continue;
    }
    if ((kind === 'checkbox' || kind === 'radio') && isInKitRow(source, match.index)) {
      continue;
    }
    if (ALLOW.test(source.slice(0, match.index))) {
      continue;
    }
    found.push({
      line: lineOf(source, match.index),
      kind,
      snippet: match[0].replace(/\s+/g, ' ').slice(0, 80),
    });
  }
  return found;
}

/** What to use instead, for the report line. */
export function controlReplacementOf(kind: NativeControlKind): string {
  switch (kind) {
    case 'checkbox':
      return "the kit's Switch, or a checkbox inside <label tc-choice> / tc-check-row";
    case 'radio':
      return 'a radio inside <label tc-choice> or <label tc-segment>, or the kit Select';
    case 'number':
    case 'inputmode':
      return "the kit's NumberInput (tc-number-input)";
  }
}
