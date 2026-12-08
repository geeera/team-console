import { DOCUMENT } from '@angular/common';
import { inject, Injectable, InjectionToken, signal } from '@angular/core';

/**
 * The analytics page's memory on this device (#783 S3): the last scope and range, the «Таблицей» sections and the
 * merged count each scope and range last showed (for the «Влито» stamp). Its own key rather than a field of the
 * shell's persisted state, so nothing of it rides on the app's eager path. Never sent to the Worker.
 */
export const ANALYTICS_MEMORY_KEY = 'tc.analytics.v1';
/** How many «scope|range» keys keep their merged count; the oldest go first. */
export const ANALYTICS_SEEN_MAX = 24;

export interface AnalyticsMemoryState {
  /** `null` for every project. */
  readonly project: string | null;
  /** As last asked for; the page reads it through its own query check. */
  readonly range: string | null;
  readonly tables: readonly string[];
  readonly mergedSeen: Readonly<Record<string, number>>;
}

export interface AnalyticsMemoryStorage {
  read(): string | null;
  /** May throw (quota, private mode); the page keeps working without remembering. */
  write(value: string): void;
}

export const ANALYTICS_MEMORY_STORAGE = new InjectionToken<AnalyticsMemoryStorage>(
  'ANALYTICS_MEMORY_STORAGE',
  {
    providedIn: 'root',
    factory: () => {
      const view = inject(DOCUMENT).defaultView;
      return {
        read: () => {
          try {
            return view?.localStorage.getItem(ANALYTICS_MEMORY_KEY) ?? null;
          } catch {
            // Storage disabled: the page opens with its defaults.
            return null;
          }
        },
        write: (value) => view?.localStorage.setItem(ANALYTICS_MEMORY_KEY, value),
      };
    },
  },
);

const EMPTY: AnalyticsMemoryState = { project: null, range: null, tables: [], mergedSeen: {} };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isAnalyticsMemoryState(value: unknown): value is AnalyticsMemoryState {
  if (!isRecord(value)) {
    return false;
  }
  const { project, range, tables, mergedSeen } = value;
  return (
    (project === null || typeof project === 'string') &&
    (range === null || typeof range === 'string') &&
    Array.isArray(tables) &&
    tables.every((table) => typeof table === 'string') &&
    isRecord(mergedSeen) &&
    Object.values(mergedSeen).every((count) => typeof count === 'number' && Number.isFinite(count))
  );
}

/** Whatever storage holds becomes a valid memory: garbage or an old shape start fresh. */
export function parseAnalyticsMemory(raw: string | null): AnalyticsMemoryState {
  if (raw === null) {
    return EMPTY;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isAnalyticsMemoryState(parsed) ? parsed : EMPTY;
  } catch {
    // A damaged value is the same as a first visit.
    return EMPTY;
  }
}

@Injectable({ providedIn: 'root' })
export class AnalyticsMemory {
  private readonly storage = inject(ANALYTICS_MEMORY_STORAGE);
  readonly state = signal<AnalyticsMemoryState>(parseAnalyticsMemory(this.storage.read()));

  setChoice(project: string | null, range: string): void {
    this.update((state) =>
      state.project === project && state.range === range ? state : { ...state, project, range },
    );
  }

  setTables(tables: readonly string[]): void {
    this.update((state) => ({ ...state, tables: [...tables] }));
  }

  mergedSeen(key: string): number | undefined {
    return this.state().mergedSeen[key];
  }

  /** The merged count `key` showed, kept for the newest `ANALYTICS_SEEN_MAX` keys. */
  markMergedSeen(key: string, merged: number): void {
    this.update((state) => {
      if (state.mergedSeen[key] === merged) {
        return state;
      }
      const { [key]: _previous, ...others } = state.mergedSeen;
      const kept = Object.entries(others).slice(-(ANALYTICS_SEEN_MAX - 1));
      return { ...state, mergedSeen: Object.fromEntries([...kept, [key, merged]]) };
    });
  }

  private update(updater: (state: AnalyticsMemoryState) => AnalyticsMemoryState): void {
    const next = updater(this.state());
    if (next === this.state()) {
      return;
    }
    this.state.set(next);
    try {
      this.storage.write(JSON.stringify(next));
    } catch {
      // Full or blocked storage: the choice holds for this visit and is simply not remembered.
    }
  }
}
