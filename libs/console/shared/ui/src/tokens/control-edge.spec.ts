import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '../lib');

/**
 * Every kit text control and the rule that draws its box (#1423 S7): one edge (`--control-edge`, ≥ 3:1) and one height
 * (`--control-h`, 36 px / 44 px on touch), so an input, a select and a number field side by side line up.
 */
const CONTROL_BOXES = [
  ['field/field.css', '.tc-field__control ::ng-deep .tc-input'],
  ['select/select.css', ':host(:not(.tc-select--chip)) .tc-select__trigger'],
  ['number-input/number-input.css', '.tc-number-input__group'],
  ['number-stepper/number-stepper.css', ':host'],
  ['search-field/search-field.css', '.tc-search-field__group'],
  ['time-field/time-field.css', '.tc-time-field__input'],
  ['date-picker/date-picker.css', '.tc-date-picker__input'],
] as const;

function ruleOf(file: string, selector: string): string {
  const css = readFileSync(join(LIB, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, head = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (head.trim() === selector) {
      return body;
    }
  }
  throw new Error(`${file} has no rule for ${selector}`);
}

describe('kit text controls', () => {
  it.each(CONTROL_BOXES)('%s draws %s with the control edge', (file, selector) => {
    expect(ruleOf(file, selector)).toMatch(/border:\s*var\(--border-w\)\s+solid\s+var\(--control-edge\)/);
  });

  // NumberStepper is as high as its −/+ cells, which are --control-h square.
  it.each(CONTROL_BOXES.filter(([file]) => !file.startsWith('number-stepper')))(
    '%s is one control high',
    (file, selector) => {
      expect(ruleOf(file, selector)).toMatch(/min-height:\s*var\(--control-h\);/);
    },
  );
});

// #1642: controls.css draws the focused edge of every text input, so no input keeps a glow of its own.
describe('the focus of text inputs', () => {
  const read = (file: string) => readFileSync(join(LIB, file), 'utf8');

  it.each([
    ['number-input/number-input.html', 'tc-number-input__group'],
    ['search-field/search-field.ts', 'tc-search-field__group'],
    ['time-field/time-field.ts', 'tc-time-field__input'],
    ['date-picker/date-picker.html', 'tc-date-picker__input'],
    ['sheet/confirm-dialog.ts', 'tc-confirm__input'],
  ])('%s puts the shared edge on %s', (file, box) => {
    expect(read(file)).toContain(`class="${box} tc-field-edge"`);
  });

  it('a select field has the shared edge and a chip keeps its ring', () => {
    expect(read('select/select.html')).toContain('[class.tc-field-edge]="!isChip()"');
  });

  it.each(CONTROL_BOXES)('%s draws no focus of its own for %s', (file) => {
    expect(read(file)).not.toMatch(/box-shadow:[^;]*var\(--focus\)/);
    // The red edge of an invalid input is one rule in controls.css too, so no component can miss it.
    expect(read(file)).not.toMatch(/--field-focus-edge:/);
  });
});

// #1649: the select's box rule is `:host(:not(.tc-select--chip)) .tc-select__trigger`, which outweighs a bare
// `.tc-select__trigger[aria-invalid='true']`, so an invalid select showed the grey edge at rest. The red one has to be
// written at the box rule's weight.
describe('an invalid select at rest', () => {
  it('draws the red edge over the control edge', () => {
    expect(
      ruleOf('select/select.css', ":host(:not(.tc-select--chip)) .tc-select__trigger[aria-invalid='true']"),
    ).toMatch(/border-color:\s*var\(--danger-text\);/);
  });
});
