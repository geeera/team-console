import { TEAM_ROLES } from '@shared/contracts';
import { teamAnchorOf, teamRoleAnchorOf } from './team-config-url';

describe('teamAnchorOf', () => {
  it.each(TEAM_ROLES)('reads the fragment of the %s row', (role) => {
    const anchor = teamAnchorOf(teamRoleAnchorOf(role));
    expect(anchor).toMatchObject({ section: 'roles', id: `role-${role}` });
  });

  it('points a role at its switch, and security at its model button', () => {
    expect(teamAnchorOf('role-dev')?.control).toBe('roles.dev.enabled');
    expect(teamAnchorOf('role-security')?.control).toBe('roles.security.model');
  });

  it('points #gates at the first gate control in Rules', () => {
    expect(teamAnchorOf('gates')).toEqual({ section: 'rules', id: 'gates', control: 'gates.qa' });
  });

  it.each([null, undefined, '', 'role-', 'role-nobody', 'Gates', 'gates ', 'roles-dev', 'role-dev]'])(
    'ignores %j',
    (fragment) => {
      expect(teamAnchorOf(fragment)).toBeNull();
    },
  );
});
