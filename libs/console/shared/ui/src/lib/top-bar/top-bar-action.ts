import { Directive, inject, OnDestroy, TemplateRef } from '@angular/core';
import { TopBarActions } from './top-bar-actions';

/**
 * Offers its template to the top bar while the host view lives; the template keeps the page's context (bindings,
 * click handlers). The last one created wins, and it is withdrawn on destroy.
 *
 * ```html
 * <ng-template tcTopBarAction><button tc-button size="sm" (click)="open()">Commands</button></ng-template>
 * ```
 */
@Directive({ selector: 'ng-template[tcTopBarAction]' })
export class TopBarAction implements OnDestroy {
  private readonly actions = inject(TopBarActions);
  private readonly template = inject<TemplateRef<unknown>>(TemplateRef);

  constructor() {
    this.actions.template.set(this.template);
  }

  ngOnDestroy(): void {
    if (this.actions.template() === this.template) {
      this.actions.template.set(null);
    }
  }
}
