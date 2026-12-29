import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AccountStopsStore, StopWords } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { TranslocoPipe } from '@console/shared/i18n';
import { Banner, Button, Icon } from '@console/shared/ui';

/** The shell's lazily loaded part (#1559), handed in: a static import of it here would load it with the app. */
export interface ShellStops {
  readonly store: Pick<AccountStopsStore, 'owned' | 'stopOf'>;
  readonly words: Pick<StopWords, 'when'>;
}

/**
 * The strip over every screen while work is stopped (#1559): one per stopped account the reader owns, with the way to
 * the stop page and never a resume; a member reads it only on the screens of that account's projects. It cannot be
 * dismissed. It is there on load, so it is no live region.
 */
@Component({
  selector: 'tc-stopped-banner',
  imports: [Banner, Button, Icon, RouterLink, TranslocoPipe],
  template: `
    @for (row of owned(); track row.id) {
      <div tc-banner tone="warning" data-testid="stopped-banner">
        <tc-icon tc-banner-icon name="stop" />
        <p tc-banner-text>
          <b>{{ row.key | transloco: { name: row.name, when: row.when } }}</b
          >&ngsp;
          <span class="stopped__rest">{{ 'stop.banner.rest' | transloco }}</span>
        </p>
        <div tc-banner-actions>
          <a tc-button size="sm" routerLink="/stop" data-testid="stopped-banner-open">{{
            'stop.banner.more' | transloco
          }}</a>
        </div>
      </div>
    }
    @if (memberWhen(); as when) {
      <div tc-banner tone="warning" data-testid="stopped-banner-member">
        <tc-icon tc-banner-icon name="stop" />
        <p tc-banner-text>{{ 'stop.banner.member' | transloco: { when } }}</p>
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-2);
      padding: var(--space-3) var(--space-3) 0;
    }

    :host:empty {
      display: none;
    }

    /* On a phone the first sentence and the button say enough. */
    @media (max-width: 519px) {
      .stopped__rest {
        display: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StoppedBanner {
  private readonly projects = inject(ProjectsStore);

  readonly stops = input.required<ShellStops>();
  /** The project on screen; `null` on a cross-project screen. */
  readonly slug = input<string | null>(null);

  protected readonly owned = computed(() => {
    const { store, words } = this.stops();
    const owned = store.owned();
    const key = owned.length > 1 ? 'stop.banner.leadNamed' : 'stop.banner.lead';
    return owned.flatMap(({ id, name, stoppedAt }) =>
      stoppedAt === null || stoppedAt === undefined ? [] : [{ id, name, key, when: words.when(stoppedAt) }],
    );
  });
  protected readonly memberWhen = computed(() => {
    const { store, words } = this.stops();
    const slug = this.slug();
    const stop = slug === null ? null : store.stopOf(this.projects.bySlug(slug)?.accountId);
    return stop === null || stop.isOwner ? null : words.when(stop.stoppedAt);
  });
}
