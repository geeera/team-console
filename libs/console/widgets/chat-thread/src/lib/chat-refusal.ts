import type { RunnerLaunchRefusal } from '@shared/contracts';

/** How a project gets the team's plugin, and a newer one; the plugin's repository is public. */
export const PLUGIN_INSTALL_URL = 'https://github.com/geeera/product-team-plugin#install';

/** What is wrong and what to do, in the owner's words (`chat.refusal.*`): several refusals share one remedy. */
export type ChatRefusalCopy =
  'address' | 'repository' | 'access' | 'project' | 'credential' | 'tools' | 'plugin' | 'other';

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
    case 'plugin-too-old':
      return 'plugin';
    default:
      return 'other';
  }
}
