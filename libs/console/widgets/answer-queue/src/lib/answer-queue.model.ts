import type { Signal } from '@angular/core';
import { answeredKeyOf } from '@console/entities/project';
import type { QuestionItem } from '@console/entities/question';

/**
 * What the queue reads from the list it opened over (the «Ждут вас» or Questions list): its waiting items, whether it
 * has been read again since, and a way to read it again. The queue never has an endpoint of its own (#1323).
 */
export interface AnswerQueueSource {
  /** The waiting items this caller may answer, in the list's order. */
  readonly queueItems: Signal<readonly QuestionItem[]>;
  /** Successful reads of the list so far. */
  readonly loads: Signal<number>;
  /** The projects the last successful read covered: an item of any other project is unknown, not gone. */
  readonly readSlugs: Signal<ReadonlySet<string>>;
  reload(): Promise<void>;
  /** Focus for when the queue closes and its button is gone. */
  focusLead(): void;
}

export type QueueEntryStatus = 'waiting' | 'answered' | 'skipped' | 'gone';

export interface QueueEntry {
  readonly key: string;
  /** The item as the queue snapshotted it; the card shows the list's current copy while it has one. */
  readonly item: QuestionItem;
  readonly status: QueueEntryStatus;
}

/** A fixed set (UX spec §4.1): the entries never change order or number, so «2 из 5» never jumps. */
export interface QueueState {
  readonly entries: readonly QueueEntry[];
  /** The entry on screen; `entries.length` once the queue is through. */
  readonly index: number;
}

export interface QueueProgress {
  /** 1-based place of the entry on screen among those that did not vanish. */
  readonly pos: number;
  /** The set minus the items that vanished on the way (the total drops by one for each, UX spec §4.3). */
  readonly total: number;
}

export type QueueEnd =
  | { readonly kind: 'clear' }
  | {
      readonly kind: 'summary';
      readonly answered: number;
      readonly skipped: number;
      /** Waiting items the list gained while the queue ran. */
      readonly arrived: number;
    };

export function queueKeyOf(item: Pick<QuestionItem, 'project' | 'number'>): string {
  return answeredKeyOf(item.project.slug, item.number);
}

/** A queue over these items, in their order, opened on the first. */
export function queueOf(items: readonly QuestionItem[]): QueueState {
  return {
    entries: items.map((item) => ({ key: queueKeyOf(item), item, status: 'waiting' })),
    index: 0,
  };
}

/**
 * The receipt's «ответить по очереди» (#1323): the list's items after the one just answered, then the ones before it,
 * so the owner goes on where they were. Without that item in the list, the list's order as it is.
 */
export function itemsAfter(items: readonly QuestionItem[], key: string): readonly QuestionItem[] {
  const at = items.findIndex((item) => queueKeyOf(item) === key);
  if (at === -1) {
    return items;
  }
  return [...items.slice(at + 1), ...items.slice(0, at)];
}

export function isThrough(state: QueueState): boolean {
  return state.index >= state.entries.length;
}

export function currentOf(state: QueueState): QueueEntry | null {
  return state.entries[state.index] ?? null;
}

export function progressOf(state: QueueState): QueueProgress {
  const kept = state.entries.filter((entry) => entry.status !== 'gone');
  const before = state.entries.slice(0, state.index).filter((entry) => entry.status !== 'gone').length;
  return { pos: Math.min(before + 1, kept.length), total: kept.length };
}

/** The entry on screen is answered or skipped; the queue moves to the next one in the set. */
export function settle(state: QueueState, status: 'answered' | 'skipped'): QueueState {
  const current = currentOf(state);
  if (current === null) {
    return state;
  }
  const entries = state.entries.map((entry, index) => (index === state.index ? { ...entry, status } : entry));
  return { entries, index: state.index + 1 };
}

/**
 * Lands on the next entry that still waits: each one `isGone` says vanished (answered elsewhere, closed, no longer
 * the owner's) is marked and passed over, and returned so the queue can say so.
 */
export function passOver(
  state: QueueState,
  isGone: (entry: QueueEntry) => boolean,
): { readonly state: QueueState; readonly gone: readonly QueueEntry[] } {
  const entries = [...state.entries];
  const gone: QueueEntry[] = [];
  let index = state.index;
  for (let entry = entries[index]; entry !== undefined && isGone(entry); entry = entries[index]) {
    const vanished: QueueEntry = { ...entry, status: 'gone' };
    entries[index] = vanished;
    gone.push(vanished);
    index += 1;
  }
  return gone.length === 0 ? { state, gone } : { state: { entries, index }, gone };
}

export function countOf(state: QueueState, status: QueueEntryStatus): number {
  return state.entries.filter((entry) => entry.status === status).length;
}

export function skippedItemsOf(state: QueueState): readonly QuestionItem[] {
  return state.entries.filter((entry) => entry.status === 'skipped').map((entry) => entry.item);
}

/**
 * The end screen (UX spec §4.4): the clear desk when nothing was skipped and nothing new arrived; otherwise what was
 * answered, what was skipped and what arrived, each with its way on.
 */
export function endOf(state: QueueState, arrived: number): QueueEnd {
  const skipped = countOf(state, 'skipped');
  if (skipped === 0 && arrived === 0) {
    return { kind: 'clear' };
  }
  return { kind: 'summary', answered: countOf(state, 'answered'), skipped, arrived };
}
