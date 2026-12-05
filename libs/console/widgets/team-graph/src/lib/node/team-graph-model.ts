import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import type { TeamModel } from '@shared/contracts';
import { modelNameKeyOf } from '../team-graph-words';

/** A role's model as a small chip with the family's dot, or «выключена» dashed. */
@Component({
  selector: 'tc-team-graph-model',
  imports: [TranslocoPipe],
  template: `{{ (isOff() || model() === null ? 'teamGraph.state.off' : modelKey(model()!)) | transloco }}`,
  styleUrl: './team-graph-model.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { dir: 'auto', '[class.tg-model--off]': 'isOff()' },
})
export class TeamGraphModel {
  readonly model = input<TeamModel | null>(null);
  readonly isOff = input(false);

  protected readonly modelKey = modelNameKeyOf;
}
