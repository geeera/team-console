import { compareRunnerVersions } from '@shared/contracts';

/**
 * The oldest Claude CLI a kind with a command list starts on (#1567): the version its list and launch flags were
 * checked on. The same version the runner image and the Actions template pin; `cli-floor.spec.ts` ties the three, so
 * a pin bump moves the floor in the same change, after the lists were checked on the new version.
 */
export const CLAUDE_CLI_FLOOR = '2.1.325';

/** Whether `found` is at least `floor`, compared as SemVer; a version that does not parse is never enough. */
export function meetsCliFloor(found: string, floor: string = CLAUDE_CLI_FLOOR): boolean {
  const order = compareRunnerVersions(found, floor);
  return order !== null && order >= 0;
}
