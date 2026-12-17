import {
  clampNumber,
  decimalsOf,
  formatNumber,
  numberProblemOf,
  parseTypedNumber,
  snapToStep,
  stepNumber,
} from './number-math';

const WHOLE = { min: 0, max: 10, step: 1 };
const TENTHS = { min: null, max: null, step: 0.1 };

describe('parseTypedNumber', () => {
  it.each([
    ['12', 12],
    [' 12 ', 12],
    ['1 200', 1200],
    ['-3', -3],
    ['−3', -3],
    ['2,5', 2.5],
    ['2.5', 2.5],
    ['.5', 0.5],
    ['7.', 7],
  ])('reads %j as %d', (text, value) => {
    expect(parseTypedNumber(text)).toBe(value);
  });

  it.each(['', 'abc', '1e3', '1.2.3', '--1', '12%', '1,000.5'])('refuses %j', (text) => {
    expect(parseTypedNumber(text)).toBeNull();
  });

  it.each(['1,000', '1,0', '2,5', '1,'])(
    'refuses %j in a field of whole numbers, where a comma is ambiguous',
    (text) => {
      expect(parseTypedNumber(text, { wholeNumbers: true })).toBeNull();
    },
  );

  it('still groups digits with spaces in a field of whole numbers', () => {
    expect(parseTypedNumber('1 000', { wholeNumbers: true })).toBe(1000);
    expect(parseTypedNumber('7', { wholeNumbers: true })).toBe(7);
  });
});

describe('decimalsOf and formatNumber', () => {
  it('prints a value on the decimals its step implies', () => {
    expect(decimalsOf(1)).toBe(0);
    expect(decimalsOf(0.25)).toBe(2);
    expect(decimalsOf(1e-7)).toBe(7);
    expect(formatNumber(0.1 + 0.2, 0.1)).toBe('0.3');
    expect(formatNumber(3, 1)).toBe('3');
    expect(formatNumber(-0, 1)).toBe('0');
  });
});

describe('snapToStep and clampNumber', () => {
  it('keeps a value inside its bounds and on the step grid', () => {
    expect(clampNumber(12, WHOLE)).toBe(10);
    expect(clampNumber(-1, WHOLE)).toBe(0);
    expect(snapToStep(3.6, WHOLE)).toBe(4);
    expect(snapToStep(0.26, TENTHS)).toBe(0.3);
  });

  it('starts the grid at min, as a native number input does', () => {
    expect(snapToStep(4, { min: 1, max: 10, step: 2 })).toBe(5);
    expect(numberProblemOf(4, { min: 1, max: 10, step: 2 })).toBe('step');
    expect(numberProblemOf(5, { min: 1, max: 10, step: 2 })).toBeNull();
  });
});

describe('stepNumber', () => {
  it('moves one step and stops at the bounds', () => {
    expect(stepNumber(4, 1, WHOLE)).toBe(5);
    expect(stepNumber(4, -1, WHOLE)).toBe(3);
    expect(stepNumber(10, 1, WHOLE)).toBe(10);
    expect(stepNumber(0, -1, WHOLE)).toBe(0);
  });

  it('lands an off-grid value on the next grid line in that direction', () => {
    expect(stepNumber(4.4, 1, WHOLE)).toBe(5);
    expect(stepNumber(4.4, -1, WHOLE)).toBe(4);
    expect(stepNumber(0.25, 1, TENTHS)).toBe(0.3);
  });

  it('starts an empty field at min going up and at max going down', () => {
    expect(stepNumber(null, 1, WHOLE)).toBe(0);
    expect(stepNumber(null, -1, WHOLE)).toBe(10);
    expect(stepNumber(null, 1, TENTHS)).toBe(0);
  });

  it('keeps fractional steps free of float noise', () => {
    let value = 0;
    for (let i = 0; i < 10; i += 1) {
      value = stepNumber(value, 1, TENTHS);
    }
    expect(value).toBe(1);
  });
});

describe('numberProblemOf', () => {
  it('names the bound a value crosses, min before max', () => {
    expect(numberProblemOf(-1, WHOLE)).toBe('min');
    expect(numberProblemOf(11, WHOLE)).toBe('max');
    expect(numberProblemOf(5, WHOLE)).toBeNull();
    expect(numberProblemOf(2.5, WHOLE)).toBe('step');
    expect(numberProblemOf(2.5, { ...WHOLE, step: 0.5 })).toBeNull();
  });
});
