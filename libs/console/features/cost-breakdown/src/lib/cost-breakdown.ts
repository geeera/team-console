import { LiveAnnouncer } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ANALYTICS_PATH } from '@console/entities/analytics';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, focusAfterRender, Icon, Meter } from '@console/shared/ui';
import { CostLoader } from './cost-loader';
import { EstimateText } from './estimate-text';
import { costViewOf, type CostTaskRow } from './cost-view';

/**
 * A task's or a sprint's cost with «Из чего сложилась» (#1562): by stage, by model, tokens and, on a subscription, the
 * share of the weekly limit. Reads the `CostLoader` its host provides; the label beside it is the host's.
 */
@Component({
  selector: 'tc-cost-breakdown',
  imports: [Button, EstimateText, Icon, Meter, RouterLink, TranslocoPipe],
  templateUrl: './cost-breakdown.html',
  styleUrl: './cost-breakdown.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-cost-breakdown' },
})
export class CostBreakdown {
  protected readonly loader = inject(CostLoader);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly injector = inject(Injector);
  private readonly value = viewChild<ElementRef<HTMLElement>>('value');

  readonly slug = input.required<string>();
  /** The depth of the group headings under the host's own. */
  readonly headingLevel = input<3 | 4>(3);

  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly analyticsPath = ANALYTICS_PATH;
  protected readonly isSprint = computed(() => {
    const state = this.loader.state();
    return state?.kind === 'ready' && (state.cost.detail?.sprint ?? null) !== null;
  });
  protected readonly view = computed(() => {
    const state = this.loader.state();
    return state?.kind === 'ready'
      ? costViewOf(state.cost, this.lang(), (key, params) => this.transloco.translate(key, params))
      : null;
  });

  protected taskLink(task: CostTaskRow): readonly string[] {
    return ['/p', this.slug(), 't', String(task.number)];
  }

  protected async retry(): Promise<void> {
    if (await this.loader.retry()) {
      focusAfterRender(() => this.value(), { injector: this.injector, onlyIfFocusLost: true });
    } else if (this.loader.state()?.kind === 'error') {
      await this.announcer.announce(this.transloco.translate('cost.error'), 'polite');
    }
  }
}
