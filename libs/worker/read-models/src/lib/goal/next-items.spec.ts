import { describe, expect, it } from 'vitest';
import type { GoalFactItem } from './goal-facts';
import { nextItemsOf } from './next-items';

function item(number: number, labels: readonly string[], extra: Partial<GoalFactItem> = {}): GoalFactItem {
  return {
    number,
    key: null,
    title: `#${number}`,
    url: null,
    state: 'open',
    labels,
    sprint: 7,
    queue: number,
    updatedAt: null,
    hasQuestion: false,
    designApproved: false,
    epic: false,
    children: null,
    openBlockers: 0,
    ...extra,
  };
}

const numbers = (items: ReturnType<typeof nextItemsOf>): number[] => items.map(({ item }) => item.number);

// The cases of the plugin's `ptlib/picker.py` `pick` that decide eligibility and order (plugin main 4deaee2).
describe('nextItemsOf (picker.py port)', () => {
  it('takes urgent first (hotfix, then severity), then rework, then the sprint in queue order', () => {
    const items = [
      item(10, ['status:approved', 'kind:feature']),
      item(11, ['status:approved', 'kind:bug', 'sev:high']),
      item(12, ['status:approved', 'kind:bug', 'sev:critical']),
      item(13, ['status:approved', 'kind:bug', 'sev:high', 'in-production']),
      item(14, ['status:in-progress', 'kind:feature', 'qa:changes-requested']),
      item(9, ['status:approved', 'kind:chore'], { queue: 20 }),
      item(15, ['status:approved', 'kind:feature', 'release-blocker']),
    ];
    const next = nextItemsOf(items, 7, false);
    expect(numbers(next)).toEqual([13, 12, 11, 15, 14, 10, 9]);
    expect(next.map(({ reason }) => reason)).toEqual([
      'urgent',
      'urgent',
      'urgent',
      'urgent',
      'rework',
      'planned',
      'planned',
    ]);
  });

  it('skips what the picker skips', () => {
    const items = [
      item(1, ['status:approved', 'kind:feature', 'needs:owner']),
      item(2, ['status:approved', 'kind:feature', 'needs:local']),
      item(3, ['status:approved', 'kind:feature', 'needs-design']),
      item(4, ['status:approved', 'kind:feature', 'complexity:high']),
      item(5, ['status:approved', 'kind:feature', 'foundation']),
      item(6, ['status:approved', 'kind:question']),
      item(7, ['status:approved', 'kind:feature', 'agent:qa']),
      item(8, ['status:approved', 'kind:feature', 'agent:a', 'agent:b']),
      item(9, ['status:in-progress', 'kind:feature']),
      item(10, ['status:proposed', 'kind:feature']),
      item(11, ['status:approved', 'kind:feature'], { sprint: 6 }),
      item(12, ['status:approved', 'kind:feature'], { state: 'closed' }),
      item(13, ['status:approved', 'kind:feature', 'agent:fullstack-dev-heavy']),
    ];
    expect(nextItemsOf(items, 7, false)).toEqual([]);
  });

  it('takes a designed and noted item, and a product specialist', () => {
    const items = [
      item(1, ['status:approved', 'kind:feature', 'needs-design', 'design:approved']),
      item(2, ['status:approved', 'kind:feature', 'complexity:high', 'architect-note']),
      item(3, ['status:approved', 'kind:feature', 'agent:ios-dev']),
    ];
    expect(numbers(nextItemsOf(items, 7, false))).toEqual([1, 2, 3]);
  });

  it('takes urgent fixes outside the sprint, and only them without a sprint or in a freeze', () => {
    const items = [
      item(1, ['status:approved', 'kind:feature']),
      item(2, ['status:approved', 'kind:bug', 'sev:high'], { sprint: null }),
      item(3, ['status:in-progress', 'kind:feature', 'qa:changes-requested']),
      item(4, ['status:in-progress', 'kind:bug', 'sev:critical', 'qa:changes-requested']),
    ];
    expect(numbers(nextItemsOf(items, null, false))).toEqual([4, 2, 3]);
    expect(numbers(nextItemsOf(items, 7, true))).toEqual([4, 2]);
  });
});
