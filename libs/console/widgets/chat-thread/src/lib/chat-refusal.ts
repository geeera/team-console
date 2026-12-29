import type { RunnerLaunchRefusal } from '@shared/contracts';

/** Run in the project's folder: the project's own copy of the team's plugin brings itself up to date. */
export const PLUGIN_UPDATE_COMMAND = 'python3 .claude/product-team/scripts/vendor self-update';

/** What is wrong and what to do, in the owner's words (`chat.refusal.*`): several refusals share one remedy. */
export type ChatRefusalCopy =
  | 'address'
  | 'repository'
  | 'access'
  | 'project'
  | 'credential'
  | 'tools'
  | 'pluginMissing'
  | 'pluginOld'
  | 'other';

export function chatRefusalCopyOf(refusal: RunnerLaunchRefusal): ChatRefusalCopy {
  switch (refusal) {
    case 'repository-not-configured':
      return 'address';
    case 'repository-changed':
    case 'repository-owner-changed':
      return 'repository';
    case 'repository-no-access':
      return 'access';
    case 'project-not-allowed':
      return 'project';
    case 'credential-missing':
    case 'credential-unreadable':
    case 'credential-not-allowed':
    case 'credential-source-mismatch':
    case 'oauth-on-hosted':
      return 'credential';
    case 'claude-version-refused':
    case 'git-too-old':
      return 'tools';
    case 'plugin-missing':
      return 'pluginMissing';
    case 'plugin-too-old':
      return 'pluginOld';
    default:
      return 'other';
  }
}
