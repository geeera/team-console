import {
  emptyPersistedState,
  isPersistedStateV1,
  DEFAULT_SKIN,
  DEFAULT_TEAM_VIEW,
  isQuickTaskDraft,
  isSkin,
  isTeamView,
  parsePersistedState,
  PersistedStateV1,
  QuickTaskDraft,
  scrollKeyOf,
} from './persisted-state.model';

const valid: PersistedStateV1 = {
  version: 1,
  activeSlug: 'team-console',
  pinned: ['team-console'],
  collapsed: false,
  projects: {
    'team-console': { lastPath: 'chat', scroll: { chat: 120 }, chatDraft: 'hello' },
    sheltrix: {
      lastPath: 'artifacts?type=decisions',
      scroll: {},
      chatDraft: '',
      boardTab: 'prs',
      boardFolders: ['sprint:12', 'backlog'],
    },
  },
};

describe('parsePersistedState', () => {
  it('restores a valid version-1 state as is', () => {
    expect(parsePersistedState(JSON.stringify(valid))).toEqual(valid);
  });

  it('starts fresh when nothing is stored', () => {
    expect(parsePersistedState(null)).toEqual(emptyPersistedState());
    expect(parsePersistedState('')).toEqual(emptyPersistedState());
  });

  it('discards garbage that is not JSON without throwing', () => {
    expect(parsePersistedState('{not json')).toEqual(emptyPersistedState());
  });

  it('discards an older version', () => {
    expect(parsePersistedState(JSON.stringify({ ...valid, version: 0 }))).toEqual(emptyPersistedState());
  });

  it.each<[string, unknown]>([
    ['a bare array', []],
    ['a string', 'tc.state'],
    ['pinned that is not a string array', { ...valid, pinned: [1] }],
    ['a missing collapsed flag', { ...valid, collapsed: undefined }],
    ['an activeSlug of the wrong type', { ...valid, activeSlug: 7 }],
    ['a project without chatDraft', { ...valid, projects: { x: { lastPath: '', scroll: {} } } }],
    [
      'a scroll map with a string',
      { ...valid, projects: { x: { lastPath: '', scroll: { a: '1' }, chatDraft: '' } } },
    ],
    [
      'boardFolders that is not a string array',
      { ...valid, projects: { x: { lastPath: '', scroll: {}, chatDraft: '', boardFolders: ['ok', 2] } } },
    ],
  ])('discards a wrong shape: %s', (_name, value) => {
    expect(isPersistedStateV1(value)).toBe(false);
    expect(parsePersistedState(JSON.stringify(value))).toEqual(emptyPersistedState());
  });

  it.each<[string, unknown]>([
    ['a filter', { type: 'decisions', q: 'lanes' }],
    ['a filter of a shape the console once rejected', { type: 1 }],
  ])('drops a retired artifactFilter (%s) and keeps the rest of the project', (_name, artifactFilter) => {
    const stored = {
      ...valid,
      projects: { ...valid.projects, sheltrix: { ...valid.projects['sheltrix'], artifactFilter } },
    };

    const state = parsePersistedState(JSON.stringify(stored));

    expect(state).toEqual(valid);
    expect(state.projects['sheltrix']).not.toHaveProperty('artifactFilter');
  });

  it('keeps unknown slugs (pruning is the store’s job, against the project list)', () => {
    const state = parsePersistedState(JSON.stringify(valid));
    expect(Object.keys(state.projects)).toEqual(['team-console', 'sheltrix']);
  });
});

const quickTaskDraft: QuickTaskDraft = {
  slug: 'team-console',
  title: 'Fix the footer',
  body: '',
  kind: 'bug',
  sprintTarget: 'next',
  idempotencyKey: 'key-1',
  savedAt: '2026-11-14T10:00:00.000Z',
};

describe('isQuickTaskDraft', () => {
  it('accepts a well-shaped draft', () => {
    expect(isQuickTaskDraft(quickTaskDraft)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['not a record', 'draft'],
    ['an unknown kind', { ...quickTaskDraft, kind: 'epic' }],
    ['an unknown sprint target', { ...quickTaskDraft, sprintTarget: 'later' }],
    ['a missing idempotency key', { ...quickTaskDraft, idempotencyKey: undefined }],
    ['a non-string title', { ...quickTaskDraft, title: 7 }],
  ])('rejects %s', (_name, value) => {
    expect(isQuickTaskDraft(value)).toBe(false);
  });
});

describe('parsePersistedState with a quick task draft', () => {
  it('restores a valid draft and discards a malformed one', () => {
    const withDraft = { ...valid, quickTaskDraft: quickTaskDraft };
    expect(parsePersistedState(JSON.stringify(withDraft))).toEqual(withDraft);
    const malformed = { ...valid, quickTaskDraft: { ...quickTaskDraft, kind: 'epic' } };
    expect(parsePersistedState(JSON.stringify(malformed))).toEqual(emptyPersistedState());
  });
});

describe('scrollKeyOf', () => {
  it('drops the query and the fragment', () => {
    expect(scrollKeyOf('artifacts?type=decisions&q=x')).toBe('artifacts');
    expect(scrollKeyOf('needs-you#n12')).toBe('needs-you');
    expect(scrollKeyOf('chat')).toBe('chat');
  });
});

describe('skin (#1179)', () => {
  it('defaults to «Пульт» (#1253) and stores no skin until one is chosen', () => {
    expect(DEFAULT_SKIN).toBe('pult');
    expect(emptyPersistedState().skin).toBeUndefined();
  });

  it('knows exactly the two looks', () => {
    expect(isSkin('classic')).toBe(true);
    expect(isSkin('pult')).toBe(true);
    expect(isSkin('paper')).toBe(false);
    expect(isSkin(undefined)).toBe(false);
  });

  it('accepts a state with a skin or without one, and refuses an unknown skin', () => {
    expect(isPersistedStateV1({ ...valid, skin: 'pult' })).toBe(true);
    expect(isPersistedStateV1({ ...valid, skin: 'classic' })).toBe(true);
    expect(isPersistedStateV1(valid)).toBe(true);
    expect(isPersistedStateV1({ ...valid, skin: 'neon' })).toBe(false);
    expect(isPersistedStateV1({ ...valid, skin: 1 })).toBe(false);
  });

  it('starts fresh when the stored skin is not one of the two', () => {
    expect(parsePersistedState(JSON.stringify({ ...valid, skin: 'neon' }))).toEqual(emptyPersistedState());
  });
});

describe('team view (#1155)', () => {
  it('defaults to the graph and knows exactly the two views', () => {
    expect(DEFAULT_TEAM_VIEW).toBe('graph');
    expect(emptyPersistedState().teamView).toBeUndefined();
    expect(isTeamView('graph')).toBe(true);
    expect(isTeamView('steps')).toBe(true);
    expect(isTeamView('list')).toBe(false);
  });

  it('accepts a state with a view or without one, and refuses an unknown view', () => {
    expect(isPersistedStateV1({ ...valid, teamView: 'steps' })).toBe(true);
    expect(isPersistedStateV1(valid)).toBe(true);
    expect(isPersistedStateV1({ ...valid, teamView: 'list' })).toBe(false);
  });
});

describe('the hints for the shell’s layout (#1689)', () => {
  it('are absent until known, and a state with anything but a boolean is refused', () => {
    expect(emptyPersistedState().ownsAccount).toBeUndefined();
    expect(isPersistedStateV1({ ...valid, ownsAccount: false })).toBe(true);
    expect(isPersistedStateV1({ ...valid, ownsAccount: 'yes' })).toBe(false);
    expect(isPersistedStateV1({ ...valid, showsStop: true })).toBe(true);
    expect(isPersistedStateV1({ ...valid, showsStop: 1 })).toBe(false);
  });
});
