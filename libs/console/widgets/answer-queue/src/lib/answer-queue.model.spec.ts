import type { QuestionItem } from '@console/entities/question';
import {
  countOf,
  currentOf,
  endOf,
  isThrough,
  itemsAfter,
  passOver,
  progressOf,
  queueKeyOf,
  queueOf,
  settle,
  skippedItemsOf,
} from './answer-queue.model';

function item(slug: string, number: number): QuestionItem {
  return { project: { slug, name: slug }, number } as QuestionItem;
}

const ITEMS = [item('a', 1), item('a', 2), item('b', 7), item('b', 8), item('a', 3)];

describe('answer queue model', () => {
  it('snapshots the items in the list order and opens on the first', () => {
    const state = queueOf(ITEMS);
    expect(state.entries.map((entry) => entry.key)).toEqual(ITEMS.map(queueKeyOf));
    expect(currentOf(state)?.item).toBe(ITEMS[0]);
    expect(progressOf(state)).toEqual({ pos: 1, total: 5 });
  });

  it('moves on after an answer or a skip and keeps the total fixed', () => {
    let state = queueOf(ITEMS);
    state = settle(state, 'answered');
    expect(progressOf(state)).toEqual({ pos: 2, total: 5 });
    state = settle(state, 'skipped');
    expect(progressOf(state)).toEqual({ pos: 3, total: 5 });
    expect(countOf(state, 'answered')).toBe(1);
    expect(skippedItemsOf(state)).toEqual([ITEMS[1]]);
  });

  it('passes over the items that vanished and drops them from the total', () => {
    let state = settle(queueOf(ITEMS), 'answered');
    const vanished = new Set([queueKeyOf(ITEMS[1] as QuestionItem), queueKeyOf(ITEMS[2] as QuestionItem)]);
    const result = passOver(state, (entry) => vanished.has(entry.key));
    state = result.state;
    expect(result.gone.map((entry) => entry.item.number)).toEqual([2, 7]);
    expect(currentOf(state)?.item.number).toBe(8);
    expect(progressOf(state)).toEqual({ pos: 2, total: 3 });
  });

  it('leaves the state as it is when nothing vanished', () => {
    const state = queueOf(ITEMS);
    expect(passOver(state, () => false).state).toBe(state);
  });

  it('is through after the last entry, even when the last ones vanished', () => {
    let state = queueOf(ITEMS.slice(0, 3));
    state = settle(state, 'answered');
    state = passOver(state, () => true).state;
    expect(isThrough(state)).toBe(true);
    expect(currentOf(state)).toBeNull();
    expect(progressOf(state)).toEqual({ pos: 1, total: 1 });
  });

  describe('the end', () => {
    it('is the clear desk when nothing was skipped and nothing arrived', () => {
      const state = settle(settle(queueOf(ITEMS.slice(0, 2)), 'answered'), 'answered');
      expect(endOf(state, 0)).toEqual({ kind: 'clear' });
    });

    it('sums up the answered and the skipped', () => {
      const state = settle(settle(queueOf(ITEMS.slice(0, 2)), 'answered'), 'skipped');
      expect(endOf(state, 0)).toEqual({ kind: 'summary', answered: 1, skipped: 1, arrived: 0 });
    });

    it('is not the clear desk while new items arrived', () => {
      const state = settle(queueOf(ITEMS.slice(0, 1)), 'answered');
      expect(endOf(state, 2)).toEqual({ kind: 'summary', answered: 1, skipped: 0, arrived: 2 });
    });
  });

  describe('itemsAfter', () => {
    it('starts after the answered item and wraps round to the ones before it', () => {
      expect(itemsAfter(ITEMS, queueKeyOf(ITEMS[2] as QuestionItem)).map((one) => one.number)).toEqual([
        8, 3, 1, 2,
      ]);
    });

    it('keeps the list order when the item is not in it', () => {
      expect(itemsAfter(ITEMS, queueKeyOf(item('c', 9)))).toBe(ITEMS);
    });
  });
});
