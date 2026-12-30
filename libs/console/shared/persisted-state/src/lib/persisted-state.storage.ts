import { inject, InjectionToken } from '@angular/core';
import { DeviceReader, type PersonStorage } from '@console/shared/platform';
import { PERSISTED_STATE_NAME } from './persisted-state.model';

/** The one storage seam of the store; tests and Storybook supply an in-memory one. */
export type PersistedStateStorage = PersonStorage;

export const PERSISTED_STATE_STORAGE = new InjectionToken<PersistedStateStorage>('PERSISTED_STATE_STORAGE', {
  providedIn: 'root',
  factory: () => inject(DeviceReader).storageOf(PERSISTED_STATE_NAME),
});

export function memoryPersistedStateStorage(initial: string | null = null): PersistedStateStorage & {
  value: string | null;
} {
  return {
    value: initial,
    read() {
      return this.value;
    },
    write(value: string) {
      this.value = value;
    },
    isOpen: () => true,
  };
}
