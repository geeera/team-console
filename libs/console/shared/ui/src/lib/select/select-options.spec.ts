import { flattenOptions, groupsOf, stepIndex, typeAheadIndexOf, type SelectOption } from './select-options';

const OPTIONS: readonly SelectOption[] = [
  { value: 'audit', label: 'Audit' },
  { value: 'burn', label: 'Burn' },
  { value: 'chat', label: 'Chat', disabled: true },
  { value: 'digest', label: 'Digest' },
  { value: 'design', label: 'Design revision' },
];

describe('groupsOf / flattenOptions', () => {
  it('wraps a flat list in one unnamed group and prefers the groups when given', () => {
    expect(groupsOf(OPTIONS, null)).toEqual([{ options: OPTIONS }]);
    expect(groupsOf(OPTIONS, [])).toEqual([{ options: OPTIONS }]);
    const groups = [{ label: 'A', options: OPTIONS.slice(0, 2) }, { options: OPTIONS.slice(2) }];
    expect(groupsOf([], groups)).toBe(groups);
    expect(flattenOptions(groups)).toEqual(OPTIONS);
  });
});

describe('stepIndex', () => {
  it('moves one option at a time, skipping disabled ones, and does not wrap at the ends', () => {
    expect(stepIndex(OPTIONS, 0, 1)).toBe(1);
    expect(stepIndex(OPTIONS, 1, 1)).toBe(3);
    expect(stepIndex(OPTIONS, 4, 1)).toBe(4);
    expect(stepIndex(OPTIONS, 3, -1)).toBe(1);
    expect(stepIndex(OPTIONS, 0, -1)).toBe(0);
  });

  it('lands on the first or last enabled option for Home and End, and from nowhere', () => {
    expect(stepIndex(OPTIONS, 3, 'first')).toBe(0);
    expect(stepIndex(OPTIONS, 0, 'last')).toBe(4);
    expect(stepIndex(OPTIONS, -1, 1)).toBe(0);
    expect(stepIndex(OPTIONS, -1, -1)).toBe(4);
    const lastDisabled = [...OPTIONS.slice(0, 4), { ...OPTIONS[4], disabled: true } as SelectOption];
    expect(stepIndex(lastDisabled, 0, 'last')).toBe(3);
  });

  it('answers -1 when every option is disabled', () => {
    const none = OPTIONS.map((option) => ({ ...option, disabled: true }));
    expect(stepIndex(none, -1, 'first')).toBe(-1);
    expect(stepIndex(none, -1, 1)).toBe(-1);
  });
});

describe('typeAheadIndexOf', () => {
  it('finds the first enabled option whose label starts with the typed word, from the current one on', () => {
    expect(typeAheadIndexOf(OPTIONS, -1, 'd')).toBe(3);
    expect(typeAheadIndexOf(OPTIONS, 3, 'de')).toBe(4);
    expect(typeAheadIndexOf(OPTIONS, 0, 'B')).toBe(1);
    expect(typeAheadIndexOf(OPTIONS, 0, 'c')).toBe(-1);
  });

  it('cycles through the options starting with a letter when it is pressed again, wrapping round', () => {
    expect(typeAheadIndexOf(OPTIONS, 3, 'dd')).toBe(4);
    expect(typeAheadIndexOf(OPTIONS, 4, 'ddd')).toBe(3);
  });

  it('ignores case and answers -1 for an empty buffer or no match', () => {
    expect(typeAheadIndexOf(OPTIONS, -1, 'AU')).toBe(0);
    expect(typeAheadIndexOf(OPTIONS, -1, '')).toBe(-1);
    expect(typeAheadIndexOf(OPTIONS, -1, 'zz')).toBe(-1);
  });
});
