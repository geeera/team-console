import { seed, type Stack } from './stack';
import { switchToConsoleTracker } from './tracker-seed';

export interface ConsoleProject {
  readonly slug: string;
  /** The item key prefix (`TC` → `TC-12`). */
  readonly prefix: string;
}

export interface ConsoleProjectSeed {
  /** Every repository to register; default the fixture repository only. */
  readonly repos?: readonly string[];
  /** Which of them move onto the console tracker; default `team-console` as `TC`. */
  readonly consoleProjects?: readonly ConsoleProject[];
}

/**
 * A fresh database with the owner connected, `repos` registered and `consoleProjects` on the console tracker: the
 * start of every spec about the console's own tracker (#1226), which the specs used to define one by one.
 */
export async function seedConsoleProjects(
  stack: Stack,
  workerIndex: number,
  {
    repos = ['geeera/team-console'],
    consoleProjects = [{ slug: 'team-console', prefix: 'TC' }],
  }: ConsoleProjectSeed = {},
): Promise<void> {
  await seed(stack, repos);
  for (const project of consoleProjects) {
    await switchToConsoleTracker(workerIndex, project.slug, project.prefix);
  }
}
