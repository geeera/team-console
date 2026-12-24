import { afterNextRender, ChangeDetectionStrategy, Component, inject, Injector, input } from '@angular/core';
import { attachmentFailureOfKind, attachmentFixture, AttachmentsApi } from '@console/entities/attachment';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button } from '@console/shared/ui';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { AttachmentViewer } from './attachment-viewer';

/** `.storybook/main.ts` answers the content route of the first two ids; the last one does not load. */
const FILES = [
  attachmentFixture({ id: '01KD0000000000000000000001', name: 'Фото 1.png' }),
  attachmentFixture({ id: '01KD0000000000000000000002', name: 'Фото 2.png' }),
  attachmentFixture({
    id: '01KD0000000000000000000020',
    name: 'Запись экрана.mp4',
    mediaType: 'video/mp4',
    kind: 'video',
  }),
  attachmentFixture({ id: '01KD0000000000000000000099', name: 'Не открывается.png' }),
];

/** Opens the viewer as soon as the story renders, so the story shows the viewer itself. */
@Component({
  selector: 'tc-story-attachment-viewer-host',
  imports: [Button, TranslocoPipe],
  template: `
    <button tc-button type="button" (click)="open()">
      {{ 'attachments.viewer.stage' | transloco }}
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ViewerHost {
  private readonly viewer = inject(AttachmentViewer);
  private readonly injector = inject(Injector);
  readonly start = input(0);
  readonly canRemove = input(true);

  constructor() {
    afterNextRender(() => this.open());
  }

  protected open(): void {
    const start = FILES[this.start()]?.id ?? '';
    void this.viewer.open(
      {
        slug: 'tc',
        files: FILES,
        start,
        canRemove: this.canRemove(),
        onRemoved: () => undefined,
        returnFocus: () => undefined,
      },
      this.injector,
    );
  }
}

interface Args {
  readonly start: number;
  readonly canRemove: boolean;
  readonly failure: 'budget' | 'connection';
}

const meta: Meta<Args> = {
  title: 'Features/Attachment viewer',
  decorators: [moduleMetadata({ imports: [ViewerHost] })],
  // The viewer renders in the CDK overlay container, outside the story root; axe must see both.
  parameters: { a11y: { context: 'body' } },
  render: (args) => ({
    props: args,
    applicationConfig: {
      providers: [
        {
          provide: AttachmentsApi,
          useValue: {
            probe: () => Promise.resolve({ ok: false, failure: attachmentFailureOfKind(args.failure) }),
            remove: () => Promise.resolve({ ok: true, value: null }),
          },
        },
      ],
    },
    template: '<tc-story-attachment-viewer-host [start]="start" [canRemove]="canRemove" />',
  }),
  args: { start: 0, canRemove: true, failure: 'connection' },
};

export default meta;
type Story = StoryObj<Args>;

export const Picture: Story = {};
export const PicturePhone: Story = { globals: { viewport: { value: 'iphone', isRotated: false } } };
export const Member: Story = { args: { canRemove: false } };
/** Nothing is read before play. */
export const Video: Story = { args: { start: 2 } };
export const NotShown: Story = { args: { start: 3 } };
export const BudgetSpent: Story = { args: { start: 3, failure: 'budget' } };
