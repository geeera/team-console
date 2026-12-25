import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { PullRequestSummaryDto } from '@shared/contracts';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, Icon } from '@console/shared/ui';

/**
 * What the summary block shows: the first read on its way, the author's text, no text (no section or an empty one),
 * or a read that failed, which is not "no text".
 */
export type OwnerSummaryState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'text'; readonly text: string; readonly truncated: boolean }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' };

export function ownerSummaryStateOf(dto: PullRequestSummaryDto): OwnerSummaryState {
  return dto.text === null ? { kind: 'missing' } : { kind: 'text', text: dto.text, truncated: dto.truncated };
}

/**
 * «Что изменится для вас» on the PR page (#1556 slice 2): the PR author's own words for the owner, labelled as theirs.
 * The text is bound by interpolation only, so Markdown, HTML and links show as the characters they are and create no
 * element; `dir="auto"` lets a right-to-left text read in its direction now that the server removed bidi controls. It
 * stands apart from the readiness card: nothing here changes whether the PR can go in.
 */
@Component({
  selector: 'tc-owner-summary',
  imports: [Button, Callout, Icon, TranslocoPipe],
  templateUrl: './owner-summary.html',
  styleUrl: './owner-summary.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-owner-summary' },
})
export class OwnerSummary {
  readonly state = input.required<OwnerSummaryState>();
  /** A retry of a failed read is on its way. */
  readonly retrying = input(false);
  readonly retry = output();
}
