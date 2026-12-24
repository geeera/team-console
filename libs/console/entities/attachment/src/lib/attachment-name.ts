import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { namePiecesOf } from './attachment-file';

/**
 * A file's name on one line, cut in the middle so its extension stays (#1555). The name is untrusted text: it is only
 * ever interpolated, in its own direction. A screen reader gets it whole.
 */
@Component({
  selector: 'tc-attachment-name',
  template: `<span class="tc-sr-only" dir="auto">{{ name() }}</span
    ><span class="name" dir="auto" aria-hidden="true"
      ><span class="name__head">{{ pieces().head }}</span
      ><span class="name__tail">{{ pieces().tail }}</span></span
    >`,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }

    .name {
      display: flex;
      min-width: 0;
      white-space: pre;
    }

    .name__head {
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .name__tail {
      flex: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttachmentName {
  readonly name = input.required<string>();

  protected readonly pieces = computed(() => namePiecesOf(this.name()));
}
