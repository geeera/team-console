import { provideHttpClient } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import type { AttachmentUploadDto } from '@shared/contracts';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { AttachButton } from './attach-button';
import { AttachField } from './attach-field';
import { attachmentFixture, LIMITS_FIXTURE, uploadFixture } from './attachment.fixture';
import {
  attachmentFailureOfKind,
  type AttachmentFailureKind,
  type AttachmentResult,
} from './attachment-failure';
import { AttachmentsApi } from './attachments.api';

const never = new Promise<never>(() => undefined);
const refused = (kind: AttachmentFailureKind): AttachmentResult<never> => ({
  ok: false,
  failure: attachmentFailureOfKind(kind, { retryAfterSeconds: 700, usedBytes: 2e9, limitBytes: 2e9 }),
});

/** The server by the file's name, so one list shows every state at once. */
const API: Partial<AttachmentsApi> = {
  limits: () => Promise.resolve({ ok: true, value: LIMITS_FIXTURE }),
  create: (_slug, { name }): Promise<AttachmentResult<AttachmentUploadDto>> => {
    const id = `01KD00000000000000000000${name.slice(0, 2)}`;
    if (name.includes('storage')) return Promise.resolve(refused('quota'));
    if (name.includes('often')) return Promise.resolve(refused('rate'));
    if (name.includes('today')) return Promise.resolve(refused('budget'));
    return Promise.resolve({ ok: true, value: uploadFixture({ id, name }) });
  },
  part: (_slug, id, n) =>
    id.endsWith('04')
      ? Promise.resolve(refused('connection'))
      : id.endsWith('02') && n > 1
        ? never
        : Promise.resolve({ ok: true, value: { n, etag: 'e' } }),
  complete: (_slug, id) =>
    id.endsWith('10')
      ? Promise.resolve({
          ok: true,
          value: attachmentFixture({ id, mediaType: 'video/mp4', kind: 'video', sizeBytes: 38_400_000 }),
        })
      : id.endsWith('03')
        ? never
        : Promise.resolve({
            ok: true,
            value: attachmentFixture({ id, mediaType: 'text/plain', kind: 'text', sizeBytes: 148_000 }),
          }),
  remove: () => Promise.resolve({ ok: true, value: null }),
};

@Component({
  selector: 'tc-story-attach-host',
  imports: [AttachButton, AttachField, TranslocoPipe],
  template: `
    <form
      style="position: relative; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); max-width: var(--measure)"
      (submit)="$event.preventDefault()"
    >
      <tc-attach-field #files slug="tc" [strip]="strip()" />
      <textarea rows="3" [attr.aria-label]="'item.comment' | transloco"></textarea>
      <div><tc-attach-button [field]="files" [labelled]="labelled()" /></div>
    </form>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class AttachHost {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly field = viewChild.required(AttachField);
  readonly names = input<readonly string[]>([]);
  readonly labelled = input(false);
  readonly strip = input(false);
  readonly over = input(false);
  private isFilled = false;

  constructor() {
    effect(() => {
      if (this.field().isOn() && !this.isFilled) {
        this.isFilled = true;
        // The inputs appear with the limits, one render later.
        setTimeout(() => this.fill());
      }
    });
    afterNextRender(() => this.host.nativeElement.querySelector('textarea')?.focus());
  }

  private fill(): void {
    const transfer = new DataTransfer();
    for (const name of this.names()) {
      const size = name.startsWith('02') ? 12_000_000 : name.includes('empty') ? 0 : 1000;
      transfer.items.add(new File([new Uint8Array(size)], name));
    }
    const input = this.host.nativeElement.querySelector<HTMLInputElement>('[data-testid="attach-input"]');
    if (input !== null && this.names().length > 0) {
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
    }
    if (this.over()) {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['x'], 'a.txt'));
      this.host.nativeElement
        .querySelector('form')
        ?.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    }
  }
}

interface Args {
  readonly names: readonly string[];
  readonly labelled: boolean;
  readonly strip: boolean;
  readonly over: boolean;
}

const meta: Meta<Args> = {
  title: 'Entities/Attach files',
  decorators: [moduleMetadata({ imports: [AttachHost] })],
  render: (args) => ({
    props: args,
    applicationConfig: { providers: [provideHttpClient(), { provide: AttachmentsApi, useValue: API }] },
    template: '<tc-story-attach-host [names]="names" [labelled]="labelled" [strip]="strip" [over]="over" />',
  }),
  args: { names: [], labelled: false, strip: false, over: false },
};

export default meta;
type Story = StoryObj<Args>;

const STATES = [
  '02 Запись экрана с очень длинным именем, которое не помещается в строку.mov',
  '04 notes.txt',
  '01 report.txt',
  '03 checking.log',
  '05 waiting.txt',
];

/** Only the paperclip: the message has no files yet. */
export const Empty: Story = {};
/** The task form's button, with its name. */
export const Labelled: Story = { args: { labelled: true } };
/** Uploading, a dropped connection, ready, checking and one in the queue. */
export const States: Story = { args: { names: STATES } };
export const StatesPhone: Story = {
  args: { names: STATES },
  globals: { viewport: { value: 'iphone', isRotated: false } },
};
/** Side by side, as the chat's composer holds them; the phone pans them sideways. */
export const Strip: Story = { args: { names: STATES, strip: true } };
export const StripPhone: Story = {
  args: { names: STATES, strip: true },
  globals: { viewport: { value: 'iphone', isRotated: false } },
};
export const StatesDark: Story = { args: { names: STATES }, globals: { theme: 'dark' } };
/** Every reason that is not the connection. */
export const Refused: Story = {
  args: { names: ['06 storage.zip', '07 often.zip', '08 today.zip', '09 empty.txt'] },
};
/** A file this browser cannot play: it goes, and the owner reads that the team will not see it. */
export const VideoUnseen: Story = { args: { names: ['10 Запись экрана.mp4'] } };
/** A drag over the form. */
export const Drop: Story = { args: { names: ['01 report.txt'], over: true } };
