import { LaunchRefusal } from '../jobs/refusal';
import { kindLaunchOf, type ListedKindLaunch, type NoCommandList } from './prompts';

/** Why the runner does not run a kind with no command list; the kind is a table key, so name-shaped. */
const NO_LIST_MESSAGE: Readonly<Record<NoCommandList, (kind: string) => string>> = {
  'not-enabled': (kind) =>
    `the runner does not run ${kind} jobs: the kind is not enabled in this runner release`,
  'not-supported': (kind) => `the runner does not run ${kind} jobs: the kind is not supported`,
};

/**
 * How a claimed kind launches (#1567): only a kind with a command list starts. Any other is refused here, before a
 * sandbox, mirror or clone exists, never launched with whatever permission rules the job user happens to have.
 */
export function listedLaunchOf(kind: string): ListedKindLaunch {
  const launch = kindLaunchOf(kind);
  const { commands } = launch;
  if (typeof commands === 'string') {
    throw new LaunchRefusal('kind-not-run', NO_LIST_MESSAGE[commands](kind));
  }
  return { ...launch, commands };
}
