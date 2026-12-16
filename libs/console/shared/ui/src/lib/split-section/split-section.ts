import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** What the label column does below the split: stack above the content, or step aside (a section index). */
export type SplitLabelWhenNarrow = 'stack' | 'hide';

/** The label column's width: a section's heading and lead, or a page's section index (narrower). */
export type SplitLabelKind = 'label' | 'index';

/**
 * The label column beside its controls (#1423 S4a, UI audit §2.3): from a `--cq-split-min` (960 px) container the
 * `[tcSplitLabel]` content takes a `--section-label-w` column, sticky at the top while its section scrolls, and the
 * rest takes the remaining width; below that the two stack exactly as a plain section does, so the phone is unchanged.
 * The label column holds a section's heading, lead and status, or a page's section index (`whenNarrow="hide"`: an
 * index has nothing to say once the sections stack under each other; `labelKind="index"` takes the narrower
 * `--section-index-w` column).
 *
 * ```html
 * <tc-split-section>
 *   <div tcSplitLabel><h2>…</h2><p>…</p></div>
 *   <tc-card>…</tc-card>
 * </tc-split-section>
 * ```
 */
@Component({
  selector: 'tc-split-section',
  template: `
    <div class="tc-split__grid">
      <div class="tc-split__label"><ng-content select="[tcSplitLabel]" /></div>
      <div class="tc-split__main"><ng-content /></div>
    </div>
  `,
  styleUrl: './split-section.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-split',
    '[class.tc-split--hide-narrow]': 'whenNarrow() === "hide"',
    '[class.tc-split--index]': 'labelKind() === "index"',
  },
})
export class SplitSection {
  readonly whenNarrow = input<SplitLabelWhenNarrow>('stack');
  readonly labelKind = input<SplitLabelKind>('label');
}
