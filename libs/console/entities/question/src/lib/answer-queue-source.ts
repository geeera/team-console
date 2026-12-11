import type { Signal } from '@angular/core';
import type { QuestionItem } from './question.model';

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
