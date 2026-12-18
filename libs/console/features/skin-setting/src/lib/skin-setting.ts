import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { isSkin, PersistedStateStore, SKINS } from '@console/shared/persisted-state';
import { Segment, SegmentedRadio } from '@console/shared/ui';

/**
 * Settings › Вид (#1179): «Классический» or «Пульт», remembered on this device and never sent anywhere. Settings says
 * "this device only" once for its whole group (#1531), so the control carries no hint of its own.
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

  protected readonly skins = SKINS;
  protected readonly active = this.store.skin;

  protected choose(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (isSkin(value)) {
      this.store.setSkin(value);
    }
  }
}
