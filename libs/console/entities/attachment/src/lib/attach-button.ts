import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  input,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon, IconButton } from '@console/shared/ui';
import type { AttachField } from './attach-field';

/** The paperclip of an `AttachField` (#1555), placed where the form keeps its actions; nothing while files are off. */
@Component({
  selector: 'tc-attach-button',
  imports: [Button, Icon, IconButton, TranslocoPipe],
  template: `
    @if (field().isOn()) {
      @if (labelled()) {
        <button
          #button
          tc-button
          variant="quiet"
          type="button"
          data-testid="attach-button"
          (click)="field().openPicker()"
        >
          <tc-icon name="paperclip" />{{ 'attachments.attach' | transloco }}
        </button>
      } @else {
        <button
          #button
          tc-icon-button
          type="button"
          data-testid="attach-button"
          [attr.aria-label]="'attachments.attach' | transloco"
          (click)="field().openPicker()"
        >
          <tc-icon name="paperclip" />
        </button>
      }
    }
  `,
  styles: `
    /* No box while files are off, so the form's gaps stay as they were. */
    :host {
      display: none;
    }

    :host(.tc-attach-button--on) {
      display: inline-flex;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.tc-attach-button--on]': 'field().isOn()' },
})
export class AttachButton {
  readonly field = input.required<AttachField>();
  /** With its name beside the paperclip, where there is room for it. */
  readonly labelled = input(false, { transform: booleanAttribute });
  private readonly button = viewChild('button', { read: ElementRef<HTMLElement> });

  constructor() {
    effect(() => {
      const field = this.field();
      untracked(() => field.registerButton(() => this.button()?.nativeElement ?? null));
    });
  }
}
