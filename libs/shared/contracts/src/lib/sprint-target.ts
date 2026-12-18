// Apart from `owner-request.ts` (#1524): the console's first screen checks a stored sprint target, and a bundler
// chunk holds whole modules, so the request guards only lazy screens use would ride along into the initial bundle.

/** Where an owner request moves an issue (#219). */
export type SprintTarget = 'current' | 'next' | 'backlog';

export const SPRINT_TARGETS: readonly SprintTarget[] = ['current', 'next', 'backlog'];
