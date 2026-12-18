import { isOneOf } from '../one-of';

// Apart from `vocabulary.ts` (#1524): the console's first screen checks a stored item kind, and a bundler chunk holds
// whole modules, so the rest of the tracker's vocabulary would ride along into the initial bundle.

export const ITEM_KINDS = ['feature', 'bug', 'chore', 'finding', 'wow', 'question'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const isItemKind = (value: unknown): value is ItemKind => isOneOf(ITEM_KINDS, value);
