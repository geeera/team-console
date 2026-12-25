import { join } from 'node:path';
import { listedLaunchOf } from '../claude/listed-launch';
import { kindLaunchOf, type ListedKindLaunch } from '../claude/prompts';
import { runnerLaunchControls, type LaunchControls } from '../jobs/launch-controls';

/**
 * Launch controls for specs that drive the job loop (#1567): a kind the runner launches keeps its own launch, and
 * any other kind of the contract runs with its own skill and an empty command list, so the loop can be tested with
 * it without the runner's table launching it. The managed settings are looked for under `root`, never on the machine
 * running the spec; the CLI floor is the runner's.
 */
export function specLaunchControls(root: string, overrides: Partial<LaunchControls> = {}): LaunchControls {
  const launchOf = (kind: string): ListedKindLaunch => {
    const launch = kindLaunchOf(kind);
    return typeof launch.commands === 'string' ? { ...launch, commands: [] } : listedLaunchOf(kind);
  };
  return {
    ...runnerLaunchControls(),
    launchOf,
    managedSettings: { folder: join(root, 'managed'), preferences: join(root, 'managed-preferences') },
    ...overrides,
  };
}
