import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { isSkin, PersistedStateStore, SKINS } from '@console/shared/persisted-state';
import { Segment, SegmentedRadio } from '@console/shared/ui';

/**
 * Settings › Вид (#1179): «Классический» or «Пульт», remembered on this device and never sent anywhere. Settings says
 * "this device only" once for its whole group (#1531); that hint sits on the group's `aria-describedby`, which a
 * screen reader reads only when focus lands on the group element itself — not on tabbing straight to a radio. So
 * the caller passes the hint's id in as `describedBy` (#1534) and each radio carries it directly.
 */
@Component({
  selector: 'tc-skin-setting',
  imports: [Segment, SegmentedRadio, TranslocoPipe],
  template: `
    <fieldset
      tc-segmented
      class="tc-form-row"
      [legend]="'settings.skin.choose' | transloco"
      data-testid="skin-setting"
    >
      @for (skin of skins; track skin) {
        <label tc-segment [attr.data-testid]="'skin-' + skin">
          <input
            type="radio"
            name="console-skin"
            [value]="skin"
            [checked]="skin === active()"
            [attr.aria-describedby]="describedBy()"
            (change)="choose($event)"
          />
          {{ 'settings.skin.' + skin | transloco }}
        </label>
      }
    </fieldset>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SkinSetting {
  private readonly store = inject(PersistedStateStore);

  /** The id of an outside hint (e.g. the device group's "this device only" lead), read from each radio directly. */
  readonly describedBy = input<string>();

  protected readonly skins = SKINS;
  protected readonly active = this.store.skin;

  protected choose(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (isSkin(value)) {
      this.store.setSkin(value);
    }
  }
}
