import type { GoalNextReason } from '@shared/contracts';
import type { GoalFactItem } from './goal-facts';

/**
 * The order a development run takes items in, ported from the plugin's `ptlib/picker.py` `pick` (plugin `main`
 * 4deaee2): its eligibility and its order, without the per-run cap, the tier and the agent registry the console
 * cannot see. A change to the picker is a change here; `next-items.spec.ts` replays its cases.
 */

const SKIP_ALWAYS: readonly string[] = ['needs:local', 'needs:owner'];
const SEV_RANK: Readonly<Record<string, number>> = { critical: 0, high: 1 };
// `agent_for` refuses these: the reviewing, planning and design roles (`NON_DEVELOPERS`), and a developer named by
// label instead of a `tier:*`.
const UNROUTABLE_AGENTS: ReadonlySet<string> = new Set([
  'pm',
  'architect',
  'ux-designer',
  'ui-designer',
  'reviewer',
  'qa',
  'qa-runner',
  'security',
  'devops',
  'analyst',
  'scribe',
  'fullstack-dev',
  'fullstack-dev-light',
  'fullstack-dev-heavy',
]);

function prefixed(labels: readonly string[], prefix: string): string | null {
  const label = labels.find((name) => name.startsWith(prefix));
  return label === undefined ? null : label.slice(prefix.length);
}

function isUrgent(item: GoalFactItem): boolean {
  if (item.labels.includes('release-blocker')) {
    return true;
  }
  return prefixed(item.labels, 'kind:') === 'bug' && (prefixed(item.labels, 'sev:') ?? '') in SEV_RANK;
}

function isHotfix(item: GoalFactItem): boolean {
  return (
    item.labels.includes('in-production') &&
    prefixed(item.labels, 'kind:') === 'bug' &&
    (prefixed(item.labels, 'sev:') ?? '') in SEV_RANK
  );
}

/** `agent_for`'s refusals the console can judge: several `agent:*` labels, or one it never routes to. */
function isUnroutable(labels: readonly string[]): boolean {
  const agents = labels
    .filter((name) => name.startsWith('agent:'))
    .map((name) => name.slice('agent:'.length));
  return agents.length > 1 || (agents.length === 1 && UNROUTABLE_AGENTS.has(agents[0] ?? ''));
}

export interface NextItem {
  readonly item: GoalFactItem;
  readonly reason: GoalNextReason;
}

/**
 * The items a run would take, in its order: urgent (hotfix first, then severity, then queue), rework after a
 * "changes requested" (queue), planned work of the current sprint (queue). `freeze`: urgent only.
 */
export function nextItemsOf(
  openItems: readonly GoalFactItem[],
  sprintNumber: number | null,
  freeze: boolean,
): NextItem[] {
  const urgent: GoalFactItem[] = [];
  const rework: GoalFactItem[] = [];
  const planned: GoalFactItem[] = [];
  for (const item of openItems) {
    const status = prefixed(item.labels, 'status:');
    if (item.state !== 'open' || (status !== 'approved' && status !== 'in-progress')) {
      continue;
    }
    if (prefixed(item.labels, 'kind:') === 'question') {
      continue;
    }
    if (SKIP_ALWAYS.some((label) => item.labels.includes(label)) || isUnroutable(item.labels)) {
      continue;
    }
    if (status === 'in-progress') {
      if (!item.labels.includes('qa:changes-requested')) {
        continue;
      }
      if (isUrgent(item)) {
        urgent.push(item);
      } else if (!freeze) {
        rework.push(item);
      }
      continue;
    }
    if (isUrgent(item)) {
      urgent.push(item);
      continue;
    }
    if (freeze || sprintNumber === null || item.sprint !== sprintNumber) {
      continue;
    }
    if (item.labels.includes('needs-design') && !item.labels.includes('design:approved')) {
      continue;
    }
    if (item.labels.includes('complexity:high') && !item.labels.includes('architect-note')) {
      continue;
    }
    if (item.labels.includes('foundation')) {
      continue;
    }
    planned.push(item);
  }
  const severity = (item: GoalFactItem): number => SEV_RANK[prefixed(item.labels, 'sev:') ?? ''] ?? 2;
  urgent.sort(
    (a, b) => Number(!isHotfix(a)) - Number(!isHotfix(b)) || severity(a) - severity(b) || a.queue - b.queue,
  );
  rework.sort((a, b) => a.queue - b.queue);
  planned.sort((a, b) => a.queue - b.queue);
  return [
    ...urgent.map((item): NextItem => ({ item, reason: 'urgent' })),
    ...rework.map((item): NextItem => ({ item, reason: 'rework' })),
    ...planned.map((item): NextItem => ({ item, reason: 'planned' })),
  ];
}
