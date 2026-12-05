import { isRunnerRole, type RunnerRole } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';

/**
 * The job role, or the launch refusal for a role the runner has no prompt and no model for. The model table itself is
 * `ROLE_MODELS` of `@shared/contracts` (#783 S1), so the Worker reads a job's model the way the runner picked it.
 */
export function jobRoleOf(role: string): RunnerRole {
  if (!isRunnerRole(role)) {
    throw new LaunchRefusal('role-unknown', `no model is configured for the role ${JSON.stringify(role)}`);
  }
  return role;
}
