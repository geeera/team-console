import type { WorkerContext } from '@worker/core';
import { SprintsRepo, type TrackerProject } from '@worker/db';
import type { ApiEnv } from '../env';
import { invalid } from './context';

/**
 * The sprint `number` names in the project: its id, `null` for none, or the 422 when it is unknown or closed. Shared
 * by the item routes and the chat's `item.plan` (#1553).
 */
export async function sprintOf(
  c: WorkerContext<ApiEnv>,
  project: TrackerProject,
  number: number | null,
): Promise<{ id: number; number: number; dueOn: string | null } | null | Response> {
  if (number === null) {
    return null;
  }
  const sprint = await new SprintsRepo(c.env.DB).findByNumber(project.slug, number);
  if (sprint === null) {
    return invalid(c, 'item-invalid', 'sprint', 'The project has no sprint with this number');
  }
  if (sprint.state === 'closed') {
    return invalid(c, 'item-invalid', 'sprint', 'The sprint is closed');
  }
  return { id: sprint.id, number: sprint.number, dueOn: sprint.dueOn };
}
