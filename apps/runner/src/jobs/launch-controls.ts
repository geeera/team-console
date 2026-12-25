import { CLAUDE_CLI_FLOOR } from '../claude/cli-floor';
import { managedSettingsPlacesOf, type ManagedSettingsPlaces } from '../claude/host-managed-settings';
import { listedLaunchOf } from '../claude/listed-launch';
import type { ListedKindLaunch } from '../claude/prompts';

/**
 * What a job's launch is judged against (#1567): the kind's launch (a kind with no command list is refused), the CLI
 * floor and the places the CLI reads managed settings from. The runner's own are compiled in; a spec passes its own so
 * it reads no file of the machine it runs on and can run the job loop with a kind the runner does not launch.
 */
export interface LaunchControls {
  readonly launchOf: (kind: string) => ListedKindLaunch;
  readonly cliFloor: string;
  readonly managedSettings: ManagedSettingsPlaces | null;
}

export function runnerLaunchControls(platform: NodeJS.Platform = process.platform): LaunchControls {
  return {
    launchOf: listedLaunchOf,
    cliFloor: CLAUDE_CLI_FLOOR,
    managedSettings: managedSettingsPlacesOf(platform),
  };
}
