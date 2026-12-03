import { ROLE_MODELS, isRunnerRole, jobModelOf, type RunnerRole } from './job-models';
import {
  MODEL_ALLOW_LIST,
  TEAM_CONFIG_PRESETS,
  TEAM_CONFIG_PRESET_ROLES,
  TEAM_CONFIG_SCHEMA,
  resolveTeamConfig,
} from './team-config';

const RUNNER_ROLES = Object.keys(ROLE_MODELS) as RunnerRole[];

describe('ROLE_MODELS', () => {
  it.each(RUNNER_ROLES)('pins %s to an allowed model equal to the recommended preset', (role) => {
    expect(MODEL_ALLOW_LIST).toContain(ROLE_MODELS[role]);
    expect(ROLE_MODELS[role]).toBe(TEAM_CONFIG_PRESET_ROLES.recommended[role].model);
  });

  it('knows the runner roles only, never an inherited key', () => {
    expect(isRunnerRole('dev-heavy')).toBe(true);
    expect(isRunnerRole('architect')).toBe(false);
    expect(isRunnerRole('__proto__')).toBe(false);
    expect(isRunnerRole('toString')).toBe(false);
  });
});

describe('jobModelOf', () => {
  it.each(RUNNER_ROLES)('falls back to ROLE_MODELS for %s without a view', (role) => {
    expect(jobModelOf(role, null)).toBe(ROLE_MODELS[role]);
  });

  it.each(RUNNER_ROLES)('gives %s the same model with no document as without a view', (role) => {
    const view = resolveTeamConfig(null, { revision: 0, accessSource: 'subscription' });
    expect(jobModelOf(role, view)).toBe(jobModelOf(role, null));
  });

  it.each(TEAM_CONFIG_PRESETS)(
    'takes each role’s model from a %s revision',
    (preset) => {
      const view = resolveTeamConfig(
        { schema: TEAM_CONFIG_SCHEMA, preset, access: { source: 'api_key' } },
        { revision: 2, accessSource: 'api_key' },
      );
      for (const role of RUNNER_ROLES) {
        expect(jobModelOf(role, view)).toBe(view.roles[role].model);
      }
    },
  );

  it('takes a role override over the preset', () => {
    const view = resolveTeamConfig(
      {
        schema: TEAM_CONFIG_SCHEMA,
        preset: 'recommended',
        access: { source: 'api_key' },
        roles: { reviewer: { model: 'claude-opus-5-5' } },
      },
      { revision: 4, accessSource: 'api_key' },
    );
    expect(jobModelOf('reviewer', view)).toBe('claude-opus-5-5');
    expect(jobModelOf('dev-light', view)).toBe(ROLE_MODELS['dev-light']);
  });
});
