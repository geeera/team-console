import { join } from 'node:path';
import { listedLaunchOf } from '../claude/listed-launch';
import { kindLaunchOf, type ListedKindLaunch } from '../claude/prompts';
import { runnerLaunchControls, type LaunchControls } from '../jobs/launch-controls';

/**
 * Launch controls for specs that drive the job loop (#1567): a kind the runner launches keeps its own launch, and
 * any other kind of the contract runs with its own skill and an empty command list, so the loop can be tested with
 * it without the runner's table launching it. No kind checks the plugin's version: the fixtures' repositories hold a
 * stub of one, and `launch-controls.spec.ts` covers the check. The managed settings are looked for under `root`, never on the machine
 * running the spec; the CLI floor is the runner's.
 */
export function specLaunchControls(root: string, overrides: Partial<LaunchControls> = {}): LaunchControls {
  const launchOf = (kind: string): ListedKindLaunch => {
    const launch = kindLaunchOf(kind);
    const listed =
      typeof launch.commands === 'string' ? { ...launch, commands: [] } : { ...listedLaunchOf(kind) };
    delete listed.minPlugin;
    return listed;
  };
  return {
    ...runnerLaunchControls(),
    launchOf,
    managedSettings: { folder: join(root, 'managed'), preferences: join(root, 'managed-preferences') },
    ...overrides,
  };
}
