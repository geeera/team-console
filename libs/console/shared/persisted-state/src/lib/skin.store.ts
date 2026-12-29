import { DOCUMENT } from '@angular/common';
import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { deviceStorageOf, type DeviceStorage } from '@console/shared/platform';

/**
 * The console's look (#1160, ADR 0012), chosen per device in Settings › App. `pult` is the default since #1253 and
 * shows as `data-skin="pult"` on `<html>`; `classic` is Paper Desk, kept for a device that chose it. Only an explicit
 * choice is stored, so a device that never chose follows the default. The pre-paint script
 * `apps/console/public/skin-init.js` repeats the keys and the values, and its spec keeps them in step.
 */
export const SKINS = ['classic', 'pult'] as const;
export type Skin = (typeof SKINS)[number];
export const DEFAULT_SKIN: Skin = 'pult';
/** Its own key: the look belongs to the device, and stays when another person signs in. */
export const SKIN_KEY = 'tc.skin.v1';

/** Where consoles before `DeviceReader` kept a person's state without naming the person. */
export const OLD_STATE_KEY = 'tc.state.v1';
const UNOWNED_KEYS: readonly string[] = [
  OLD_STATE_KEY,
  'tc.answered.v1',
  'tc.analytics.v1',
  'tc.demo-leaf.v1',
];

export function isSkin(value: unknown): value is Skin {
  return (SKINS as readonly unknown[]).includes(value);
}

function oldSkinOf(raw: string | null): Skin | null {
  try {
    const state: unknown = JSON.parse(raw ?? 'null');
    const skin = typeof state === 'object' && state !== null && 'skin' in state ? state.skin : null;
    return isSkin(skin) ? skin : null;
  } catch {
    // Not JSON: an old state that holds no look.
    return null;
  }
}

/** State that names nobody cannot be given to anybody: it goes, and only the look in it is kept. */
function dropUnownedState(storage: DeviceStorage): void {
  const old = oldSkinOf(storage.read(OLD_STATE_KEY));
  for (const key of UNOWNED_KEYS) {
    storage.remove(key);
  }
  if (old !== null && !isSkin(storage.read(SKIN_KEY))) {
    storage.write(SKIN_KEY, old);
  }
}

/** The look of this device. */
@Injectable({ providedIn: 'root' })
export class SkinStore {
  private readonly storage = deviceStorageOf(inject(DOCUMENT).defaultView, 'skin');
  private readonly chosen = signal<Skin>(this.storedSkin());

  readonly skin = this.chosen.asReadonly();

  constructor() {
    const view = inject(DOCUMENT).defaultView;
    // A tab still open on an older console writes the old keys again.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.newValue !== null && UNOWNED_KEYS.includes(event.key)) {
        dropUnownedState(this.storage);
      }
    };
    view?.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => view?.removeEventListener('storage', onStorage));
  }

  /** Stored even when it equals today's default, so a later change of the default never overrides a choice (#1253). */
  setSkin(skin: Skin): void {
    this.chosen.set(skin);
    if (this.storage.read(SKIN_KEY) !== skin) {
      this.storage.write(SKIN_KEY, skin);
    }
  }

  private storedSkin(): Skin {
    dropUnownedState(this.storage);
    const stored = this.storage.read(SKIN_KEY);
    return isSkin(stored) ? stored : DEFAULT_SKIN;
  }
}
