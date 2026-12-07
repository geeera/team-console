import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { DesignCanvas } from '@console/widgets/design-canvas';
import { map } from 'rxjs';

/**
 * `/p/:slug/artifacts`: the design canvas (#780 S5). The owner removed the list view on 2026-12-03; decisions sit on
 * the board as cards, and the canvas carries the accessible model itself.
 */
@Component({
  selector: 'tc-artifacts-section-page',
  imports: [DesignCanvas],
  template: `
    @if (slug(); as slug) {
      <tc-design-canvas [slug]="slug" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-artifacts' },
})
export class ArtifactsSectionPage {
  private readonly route = inject(ActivatedRoute);

  protected readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
}
