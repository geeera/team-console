import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { type GateDto, type PullRequestDto, type VerdictListDto } from '@shared/contracts';
import {
  GateApi,
  GateCard,
  githubPullRequestUrlOf,
  shortShaOf,
  VerdictList,
  type GateFailure,
} from '@console/entities/gate';
import { itemNumberOfSegment } from '@console/entities/item';
import { ProjectsStore } from '@console/entities/project';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, SrOnlyOnPhone, StateBlock } from '@console/shared/ui';
import { map } from 'rxjs';

type Loaded<T> =
  { readonly state: 'ok'; readonly value: T } | { readonly state: 'failed'; readonly failure: GateFailure };

interface PrView {
  readonly pr: Loaded<PullRequestDto>;
  readonly gate: Loaded<GateDto>;
  readonly verdicts: Loaded<VerdictListDto>;
}

/**
 * `/p/:slug/prs/:number` (#1106, UX spec on the issue, owner decision Q1 (a)): one pull request's console gate and
 * verdict rows, read-only for everyone with project access. The board's PR rows and a task's linked PR lead here. The
 * three reads stand apart, so a gate the console cannot judge (before the cut-over) still shows the verdicts.
 */
@Component({
  selector: 'tc-pr-section-page',
  imports: [Button, GateCard, Icon, RouterLink, SrOnlyOnPhone, StateBlock, TranslocoPipe, VerdictList],
  templateUrl: './pr-section.page.html',
  styleUrl: './pr-section.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly projects = inject(ProjectsStore);
  private readonly api = inject(GateApi);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  protected readonly number = toSignal(
    this.route.paramMap.pipe(map((params) => itemNumberOfSegment(params.get('number')))),
    { initialValue: null },
  );
  protected readonly project = computed(() => {
    const slug = this.slug();
    return slug === null ? undefined : this.projects.bySlug(slug);
  });
  protected readonly view = signal<PrView | null>(null);
  protected readonly githubUrl = computed(() => {
    const number = this.number();
    return number === null ? null : githubPullRequestUrlOf(this.project()?.repo ?? null, number);
  });
  protected readonly shortSha = shortShaOf;

  constructor() {
    effect(() => {
      const slug = this.slug();
      const number = this.number();
      if (slug !== null && number !== null) {
        untracked(() => void this.load(slug, number));
      }
    });
  }

  protected retry(): void {
    const slug = this.slug();
    const number = this.number();
    if (slug !== null && number !== null) {
      void this.load(slug, number);
    }
  }

  private async load(slug: string, number: number): Promise<void> {
    this.view.set(null);
    const [pr, gate, verdicts] = await Promise.all([
      this.api.pullRequest(slug, number),
      this.api.gate(slug, number),
      this.api.verdicts(slug, number),
    ]);
    // A later navigation owns the view now.
    if (this.slug() !== slug || this.number() !== number) {
      return;
    }
    this.view.set({ pr: loadedOf(pr), gate: loadedOf(gate), verdicts: loadedOf(verdicts) });
  }
}

function loadedOf<T>(
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: GateFailure },
): Loaded<T> {
  return result.ok ? { state: 'ok', value: result.value } : { state: 'failed', failure: result.failure };
}
