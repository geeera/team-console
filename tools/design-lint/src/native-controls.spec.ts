import { findNativeControls, isKitPrimitive } from './native-controls';

const kinds = (source: string) => findNativeControls(source).map((found) => `${found.line}:${found.kind}`);

describe('findNativeControls', () => {
  it('rejects a bare checkbox, radio and number input, and a hand-made numeric text field', () => {
    const template = `
      <input type="checkbox" [checked]="on" (change)="toggle()" />
      <label class="day">
        <input
          class="day__input"
          type='radio'
          (change)="pick(a > b)"
        />
      </label>
      <input TYPE="number" [min]="0" />
      <input tcInput type="text" inputmode="numeric" />
    `;
    expect(kinds(template)).toEqual(['2:checkbox', '4:radio', '10:number', '11:inputmode']);
    expect(findNativeControls(template)[0]?.snippet).toBe(
      '<input type="checkbox" [checked]="on" (change)="toggle()" />',
    );
  });

  it('rejects a bound type', () => {
    expect(kinds(`<input [type]="'checkbox'" />`)).toEqual(['1:checkbox']);
    expect(kinds(`<input [attr.type]="'number'" />`)).toEqual(['1:number']);
  });

  it('passes a checkbox or radio a kit row draws: inside <label tc-choice> or <label tc-segment>', () => {
    const template = `
      <label tc-choice off>
        <input type="checkbox" [checked]="urgent" />
        Urgent <small tc-choice-hint>why</small>
      </label>
      <label tc-segment [attr.data-testid]="'kind-' + kind"><input type="radio" name="kind" /> Bug</label>
    `;
    expect(findNativeControls(template)).toEqual([]);
  });

  it('does not let a closed kit row cover the input after it', () => {
    const template = `
      <label tc-choice><input type="radio" name="a" /> A</label>
      <input type="checkbox" />
    `;
    expect(kinds(template)).toEqual(['3:checkbox']);
  });

  it('passes one element after a native-control-ok comment with a reason, and only that one', () => {
    const template = `
      <!-- native-control-ok: the file input of a CSV import has no kit twin -->
      <input type="checkbox" />
      <input type="checkbox" />
      <!-- native-control-ok: -->
      <input type="number" />
    `;
    expect(kinds(template)).toEqual(['4:checkbox', '6:number']);
  });

  it('passes text inputs, the kit controls and selectors in code', () => {
    const source = `
      <input tcInput type="text" />
      <input type="search" />
      <tc-number-input [min]="0" suffix="%" />
      <button tc-switch type="button"></button>
      <button tc-toggle-chip type="button">Пн</button>
      dialog.querySelector('input[type="checkbox"]');
      const type = 'number';
    `;
    expect(findNativeControls(source)).toEqual([]);
  });
});

describe('isKitPrimitive', () => {
  it('names the kit primitives, not their stories nor a consumer', () => {
    expect(isKitPrimitive('libs/console/shared/ui/src/lib/check-row/check-row.ts')).toBe(true);
    expect(isKitPrimitive('libs/console/shared/ui/src/lib/choice/choice.stories.ts')).toBe(false);
    expect(isKitPrimitive('libs/console/features/schedule/src/lib/schedule-editor.html')).toBe(false);
  });
});
