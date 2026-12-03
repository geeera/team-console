import type { ResolvedTeamConfigDto, TeamModel, TeamRole } from './team-config';

/**
 * The model each runner role runs on when a claim carries no team configuration (an older console; ADR 0009
 * "Migration" 4): the pinned IDs of the plugin's `reference/schedule-and-models.md`, never an alias, equal to the
 * `recommended` preset. Shared (#783 S1) so the Worker derives the model of a past job exactly as the runner picked it;
 * the runner's `roles.spec.ts` fails when this table, the reference and the preset part.
 */
export const ROLE_MODELS = {
  orchestrator: 'claude-opus-5-5',
  pm: 'claude-opus-5-5',
  qa: 'claude-opus-5-5',
  security: 'claude-opus-5-5',
  reviewer: 'claude-sonnet-5',
  // The roles of a console run's `task` child (`TASK_ROLES`, ADR 0010 decision 4).
  dev: 'claude-opus-5-5',
  'dev-light': 'claude-sonnet-5',
  'dev-heavy': 'claude-fable-5-1',
} as const satisfies Readonly<Partial<Record<TeamRole, TeamModel>>>;

/** A role the runner has a prompt and a model for. */
export type RunnerRole = keyof typeof ROLE_MODELS;

export const isRunnerRole = (value: string): value is RunnerRole => Object.hasOwn(ROLE_MODELS, value);

/**
 * The model a job of `role` runs on: the role's model in the claim's resolved view, or `ROLE_MODELS` without one. The
 * runner launches with it and analytics reads it back from `jobs.team_config_revision`, so the two never disagree.
 */
export function jobModelOf(role: RunnerRole, view: ResolvedTeamConfigDto | null): string {
  return view === null ? ROLE_MODELS[role] : view.roles[role].model;
}
