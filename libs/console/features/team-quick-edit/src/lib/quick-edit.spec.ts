import { draftOf, leavesOf } from '@console/entities/team-config';
import { teamConfigViewOf } from '@console/entities/team-config/testing';
import {
  ENABLED_FORBIDDEN_ROLES,
  MODEL_ALLOW_LIST,
  NEVER_OFF_ROLES,
  TEAM_ROLES,
  checkTeamConfig,
  resolveTeamConfig,
  type TeamModel,
} from '@shared/contracts';
import {
  isFieldOfRole,
  isQuickChangeAllowed,
  isQuickNoop,
  quickDocumentOf,
  quickModelsOf,
  quickPreviousOf,
  quickSwitchKindOf,
} from './quick-edit';

const OWNER = teamConfigViewOf(
  {
    schema: 'team-config/v1',
    access: { source: 'subscription' },
    roles: { 'ui-designer': { enabled: false }, scribe: { model: 'claude-sonnet-5' } },
    gates: { qa: 'always' },
    language: 'en',
  },
  { revision: 7 },
);
const MEMBER = teamConfigViewOf(OWNER.config, { revision: 7, canManage: false });

/** Every leaf whose value differs between the stored revision and the saved document, both fully resolved. */
function changedLeaves(view: typeof OWNER, document: ReturnType<typeof quickDocumentOf>): string[] {
  const before = new Map(leavesOf(draftOf(view)));
  const after = resolveTeamConfig(document, { revision: 0, accessSource: 'subscription' });
  const next = leavesOf(draftOf({ ...view, config: document, resolved: after }));
  return next
    .filter(([path, value]) => JSON.stringify(before.get(path)) !== JSON.stringify(value))
    .map(([p]) => p);
}

describe('quickSwitchKindOf', () => {
  it('locks the roles the team cannot run without and gives security no switch at all', () => {
    for (const role of TEAM_ROLES) {
      const kind = quickSwitchKindOf(role);
      if (ENABLED_FORBIDDEN_ROLES.includes(role)) {
        expect(kind).toBe('none');
      } else if (NEVER_OFF_ROLES.includes(role)) {
        expect(kind).toBe('locked');
      } else {
        expect(kind).toBe('switch');
      }
    }
    expect(
      ['pm', 'orchestrator', 'dev', 'qa', 'reviewer'].map((role) => quickSwitchKindOf(role as never)),
    ).toEqual(['locked', 'locked', 'locked', 'locked', 'locked']);
    expect(quickSwitchKindOf('security')).toBe('none');
    expect(quickSwitchKindOf('dev-heavy')).toBe('switch');
  });
});

describe('quickModelsOf', () => {
  it('offers only models of the allow-list, and only those the role may run on', () => {
    for (const role of TEAM_ROLES) {
      expect(quickModelsOf(role).every((model) => MODEL_ALLOW_LIST.includes(model))).toBe(true);
    }
    expect(quickModelsOf('scribe')).toContain('claude-haiku-4-5-20251001');
    expect(quickModelsOf('dev')).not.toContain('claude-haiku-4-5-20251001');
    expect(quickModelsOf('security')).not.toContain('claude-fable-5-1');
  });
});

describe('isQuickChangeAllowed', () => {
  it('allows the owner a switch of a switchable role and a model of its list', () => {
    expect(isQuickChangeAllowed(OWNER, { role: 'dev-heavy', key: 'enabled', value: false })).toBe(true);
    expect(isQuickChangeAllowed(OWNER, { role: 'pm', key: 'model', value: 'claude-sonnet-5' })).toBe(true);
    expect(isQuickChangeAllowed(OWNER, { role: 'security', key: 'model', value: 'claude-sonnet-5' })).toBe(
      true,
    );
  });

  it('refuses everything to a member, whatever the change', () => {
    expect(isQuickChangeAllowed(MEMBER, { role: 'dev-heavy', key: 'enabled', value: false })).toBe(false);
    expect(isQuickChangeAllowed(MEMBER, { role: 'pm', key: 'model', value: 'claude-sonnet-5' })).toBe(false);
  });

  it('refuses a switch of a locked role or of security', () => {
    for (const role of [...NEVER_OFF_ROLES, ...ENABLED_FORBIDDEN_ROLES]) {
      expect(isQuickChangeAllowed(OWNER, { role, key: 'enabled', value: false })).toBe(false);
    }
  });

  it('refuses a model outside the role’s list, outside the allow-list, or of a role that is off', () => {
    expect(
      isQuickChangeAllowed(OWNER, { role: 'dev', key: 'model', value: 'claude-haiku-4-5-20251001' }),
    ).toBe(false);
    expect(isQuickChangeAllowed(OWNER, { role: 'security', key: 'model', value: 'claude-fable-5-1' })).toBe(
      false,
    );
    expect(
      isQuickChangeAllowed(OWNER, { role: 'dev', key: 'model', value: 'claude-opus-4' as TeamModel }),
    ).toBe(false);
    expect(OWNER.resolved.roles['ui-designer'].enabled).toBe(false);
    expect(isQuickChangeAllowed(OWNER, { role: 'ui-designer', key: 'model', value: 'claude-sonnet-5' })).toBe(
      false,
    );
  });
});

describe('quickDocumentOf', () => {
  it('builds the complete document of the held revision with only the switch changed', () => {
    const document = quickDocumentOf(OWNER, { role: 'dev-heavy', key: 'enabled', value: false });

    expect(checkTeamConfig(document).ok).toBe(true);
    expect(changedLeaves(OWNER, document)).toEqual(['roles.dev-heavy.enabled']);
    // The stored members that are not about this role stay as they were.
    expect(document.gates).toEqual({ qa: 'always' });
    expect(document.language).toBe('en');
    expect(document.access).toEqual({ source: 'subscription' });
    expect(document.roles?.scribe).toEqual({ model: 'claude-sonnet-5' });
  });

  it('builds the complete document with only the model changed', () => {
    const document = quickDocumentOf(OWNER, { role: 'pm', key: 'model', value: 'claude-sonnet-5' });

    expect(checkTeamConfig(document).ok).toBe(true);
    expect(changedLeaves(OWNER, document)).toEqual(['roles.pm.model']);
  });

  it('builds a document from a project with no stored revision yet', () => {
    const fresh = teamConfigViewOf(null);
    const document = quickDocumentOf(fresh, { role: 'devops', key: 'enabled', value: false });

    expect(checkTeamConfig(document).ok).toBe(true);
    expect(changedLeaves(fresh, document)).toEqual(['roles.devops.enabled']);
  });
});

describe('quickPreviousOf and isQuickNoop', () => {
  it('names the value a change replaces, which is what Undo sends back', () => {
    expect(quickPreviousOf(OWNER, { role: 'dev-heavy', key: 'enabled', value: false })).toEqual({
      role: 'dev-heavy',
      key: 'enabled',
      value: true,
    });
    expect(quickPreviousOf(OWNER, { role: 'scribe', key: 'model', value: 'claude-opus-5-5' }).value).toBe(
      'claude-sonnet-5',
    );
    expect(isQuickNoop(OWNER, { role: 'scribe', key: 'model', value: 'claude-sonnet-5' })).toBe(true);
    expect(isQuickNoop(OWNER, { role: 'scribe', key: 'model', value: 'claude-opus-5-5' })).toBe(false);
  });
});

describe('isFieldOfRole', () => {
  it('owns the role itself and its settings, never another role whose name starts the same', () => {
    expect(isFieldOfRole('roles.dev', 'dev')).toBe(true);
    expect(isFieldOfRole('roles.dev.model', 'dev')).toBe(true);
    expect(isFieldOfRole('roles.dev-heavy.model', 'dev')).toBe(false);
    expect(isFieldOfRole('access.source', 'dev')).toBe(false);
  });
});
