import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import type { TeamGraphHero as HeroView } from '@console/entities/team-graph';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { elapsedOf } from '../team-graph-words';

/**
 * The hero strip above the graph (#781 «Пульт»): the pulse, «Шаг n из 20» with its progress, how long the run has gone
 * and four counters. A paused or stale run keeps the strip with the pulse held still. Decorative numbers aside, all
 * of it is text: the counters are a description list.
 */
@Component({
  selector: 'tc-team-graph-hero',
  imports: [TranslocoPipe],
  template: `
    <section class="tg-hero tc-night" [attr.aria-label]="'teamGraph.hero.label' | transloco">
      <div class="tg-hero__status">
        <span class="tg-hero__pulse" aria-hidden="true"></span>
        <span class="tg-hero__step">{{
          'teamGraph.hero.step' | transloco: { n: hero().step, max: hero().maxSteps }
        }}</span>
        <span class="tg-hero__bar" aria-hidden="true"
          ><span [style.inline-size.%]="hero().progress * 100"></span
        ></span>
        @if (elapsed(); as text) {
          <span class="tg-hero__elapsed">{{ text }}</span>
        }
      </div>
      <dl class="tg-hero__stats">
        <div class="tg-hero__stat">
          <dt>{{ 'teamGraph.hero.working' | transloco }}</dt>
          <dd>{{ hero().working }}</dd>
        </div>
        <div class="tg-hero__stat">
          <dt>{{ 'teamGraph.hero.queued' | transloco }}</dt>
          <dd>{{ hero().queued }}</dd>
        </div>
        <div class="tg-hero__stat">
          <dt>{{ 'teamGraph.hero.waiting' | transloco }}</dt>
          <dd>{{ hero().waiting }}</dd>
        </div>
        <div class="tg-hero__stat tg-hero__stat--merged">
          <dt>{{ 'teamGraph.hero.merged' | transloco }}</dt>
          <dd>{{ hero().merged }}</dd>
        </div>
      </dl>
    </section>
  `,
  styleUrl: './team-graph-hero.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.tg-hero--still]': '!isMoving()', '[class.tg-hero--stamp]': 'isStamping()' },
})
export class TeamGraphHero {
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  readonly hero = input.required<HeroView>();
  readonly startedAt = input<string | null>(null);
  /** The time of the last read: the elapsed time is judged against it, not a ticking clock. */
  readonly nowMs = input(0);
  readonly isMoving = input(false);
  readonly isStamping = input(false);

  protected readonly elapsed = computed(() => {
    this.lang();
    return elapsedOf((key, params) => this.transloco.translate(key, params), this.startedAt(), this.nowMs());
  });
}
