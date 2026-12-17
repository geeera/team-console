import { describe, expect, it } from 'vitest';
import { epicChoiceOf, epicChoiceValueOf, epicChoicesOf, type EpicChoicesInput } from './epic-choices';

const BASE: EpicChoicesInput = {
  facets: {
    projects: [
      { project: 'tc', epics: [{ number: 40, key: 'TC-40', title: 'Хранилище' }] },
      {
        project: 'acme',
        epics: [
          { number: 7, key: null, title: 'Тарифы' },
          { number: 3, key: null, title: null },
        ],
      },
    ],
    truncated: false,
  },
  seen: new Map(),
  project: null,
  epic: null,
  keyPrefixOf: (project) => (project === 'tc' ? 'TC' : null),
};

describe('epicChoicesOf (#1445)', () => {
  it('groups every project’s epics by slug, each named by its key and title', () => {
    expect(epicChoicesOf(BASE)).toEqual([
      {
        project: 'acme',
        epics: [
          { number: 3, label: '#3' },
          { number: 7, label: '#7 Тарифы' },
        ],
      },
      { project: 'tc', epics: [{ number: 40, label: 'TC-40 Хранилище' }] },
    ]);
  });

  it('with a project chosen gives its epics only, adding the seen ones and the URL’s', () => {
    const groups = epicChoicesOf({
      ...BASE,
      project: 'tc',
      epic: 44,
      seen: new Map([
        ['tc', new Set([41, 40])],
        ['acme', new Set([9])],
      ]),
    });
    expect(groups).toEqual([
      {
        project: 'tc',
        epics: [
          { number: 40, label: 'TC-40 Хранилище' },
          { number: 41, label: 'TC-41' },
          { number: 44, label: 'TC-44' },
        ],
      },
    ]);
  });

  it('falls back to the epics the entries named while the facets have not answered', () => {
    expect(epicChoicesOf({ ...BASE, facets: null, seen: new Map([['acme', new Set([5])]]) })).toEqual([
      { project: 'acme', epics: [{ number: 5, label: '#5' }] },
    ]);
  });
});

describe('epicChoiceOf', () => {
  it('reads a bare number, and a project with its number', () => {
    expect(epicChoiceOf('40')).toEqual({ project: null, epic: 40 });
    expect(epicChoiceOf(epicChoiceValueOf('acme-2', 7))).toEqual({ project: 'acme-2', epic: 7 });
  });

  it.each(['', 'none', '0', '-1', 'Acme/4', 'acme/', '/4', '99999999999999999'])('refuses %j', (value) => {
    expect(epicChoiceOf(value)).toBeNull();
  });
});
