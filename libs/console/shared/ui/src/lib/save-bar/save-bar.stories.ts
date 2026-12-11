import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { SaveBar } from './save-bar';

interface Args {
  readonly countText: string;
  readonly label: string;
  readonly offReason: string | null;
}

const meta: Meta<Args> = {
  title: 'Kit/Save bar',
  decorators: [moduleMetadata({ imports: [SaveBar] })],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--page-max)">
        <tc-save-bar
          [countText]="countText"
          [label]="label"
          discardText="Отменить"
          reviewText="Проверить и сохранить"
          [offReason]="offReason"
        />
      </div>
    `,
  }),
  args: { countText: '3 изменения', label: 'Несохранённые изменения', offReason: null },
};

export default meta;
type Story = StoryObj<Args>;

/** Three edits waiting: Review and save is the next action. */
export const Unsaved: Story = {};
/** One edit, in its singular form. */
export const OneChange: Story = { args: { countText: '1 изменение' } };
/** Offline: Review and save stays focusable, off, with the reason under the count. */
export const Offline: Story = { args: { offReason: 'Нет сети: отправить нельзя.' } };
/** A typed value is out of its range. */
export const InvalidValue: Story = { args: { offReason: 'Исправьте поля: 2' } };
