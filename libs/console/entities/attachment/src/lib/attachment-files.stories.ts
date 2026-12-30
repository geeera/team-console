import type { AttachmentDto } from '@shared/contracts';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { attachmentFixture } from './attachment.fixture';
import { attachmentFailureOfKind } from './attachment-failure';
import type { ShownAttachment } from './attachment-file';
import { AttachmentFiles } from './attachment-files';
import { AttachmentsApi } from './attachments.api';

/** `.storybook/main.ts` answers the content route of these ids with a picture; any other id does not load. */
const picture = (n: number): AttachmentDto =>
  attachmentFixture({
    id: `01KD00000000000000000000${String(n).padStart(2, '0')}`,
    name: `Фото ${String(n)}.png`,
  });
const CLIP = attachmentFixture({
  id: '01KD0000000000000000000020',
  name: 'Запись экрана.mp4',
  mediaType: 'video/mp4',
  kind: 'video',
  sizeBytes: 38_400_000,
});
const CLIP_WITH_FRAMES: ShownAttachment = { ...CLIP, id: '01KD0000000000000000000022', frames: [picture(3)] };
const REPORT = attachmentFixture({
  id: '01KD0000000000000000000021',
  name: 'Отчёт о скорости загрузки главного экрана за декабрь 2026 года.pdf',
  mediaType: 'application/pdf',
  kind: 'pdf',
});
const gone = (file: AttachmentDto, deletedReason: 'owner' | 'expired'): AttachmentDto => ({
  ...file,
  state: 'deleted',
  deletedReason,
});

interface Args {
  readonly files: readonly ShownAttachment[];
  readonly canRemove: boolean;
  readonly edge: 'start' | 'end';
}

const meta: Meta<Args> = {
  title: 'Entities/Attached files',
  decorators: [moduleMetadata({ imports: [AttachmentFiles] })],
  render: (args) => ({
    props: args,
    applicationConfig: {
      providers: [
        {
          provide: AttachmentsApi,
          useValue: {
            probe: () => Promise.resolve({ ok: false, failure: attachmentFailureOfKind('budget') }),
          },
        },
      ],
    },
    template: `<div style="max-width: var(--measure)">
      <tc-attachment-files slug="tc" [files]="files" [canRemove]="canRemove" [edge]="edge" />
    </div>`,
  }),
  args: { files: [picture(1), picture(2), CLIP, REPORT], canRemove: true, edge: 'start' },
};

export default meta;
type Story = StoryObj<Args>;

/** Pictures, a video and a file the owner may delete. */
export const Mixed: Story = {};
export const Member: Story = { args: { canRemove: false } };
export const Dark: Story = { globals: { theme: 'dark' } };
/** A video under its first frame, and one without any. */
export const Videos: Story = { args: { files: [CLIP_WITH_FRAMES, CLIP] } };
export const VideosDark: Story = { args: Videos.args, globals: { theme: 'dark' } };
/** Two rows and «Ещё N». */
export const Many: Story = { args: { files: Array.from({ length: 10 }, (_, n) => picture(n + 1)) } };
export const ManyPhone: Story = {
  args: { files: Array.from({ length: 10 }, (_, n) => picture(n + 1)) },
  globals: { viewport: { value: 'iphone', isRotated: false } },
};
/** One picture and a file by the end edge, as in the owner's chat message. */
export const AtTheEnd: Story = { args: { files: [picture(1), REPORT], edge: 'end' } };
/** «Не удалось показать»; a second failed try finds the day's reads spent. */
export const NotShown: Story = { args: { files: [picture(99)] } };
export const Deleted: Story = { args: { files: [gone(picture(1), 'owner'), gone(REPORT, 'expired')] } };
