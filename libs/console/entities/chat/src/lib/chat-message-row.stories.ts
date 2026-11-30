import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { ChatMessageRow, type ChatMessageView, type ChatSendState } from './chat-message-row';
import { ownerMessageFixture, pmMessageFixture } from './chat.fixture';

interface Args {
  readonly message: ChatMessageView;
  readonly state: ChatSendState;
}

const meta: Meta<Args> = {
  title: 'Entities/Chat message',
  decorators: [moduleMetadata({ imports: [ChatMessageRow] })],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--log-max)">
        <tc-chat-message [message]="message" [state]="state" />
      </div>
    `,
  }),
  args: { message: pmMessageFixture(), state: 'sent' },
};

export default meta;
type Story = StoryObj<Args>;

/** The PM's letter: avatar, name and time, the body as markdown in the display face (#17, Paper Desk). */
export const Pm: Story = {};

/** A long reply with headings, a list and a link — the renderer's allow-list at work. */
export const PmLongMarkdown: Story = {
  args: {
    message: pmMessageFixture({
      body: [
        '## Sprint 03, day 4',
        '',
        'Done since yesterday: the board folders (#557) and the runner card (#464).',
        '',
        '1. #88 is in review — [the PR](https://github.com/geeera/team-console/pull/88)',
        '2. #91 waits for QA',
        '3. #93 needs your go on the design',
        '',
        '> A note: the demo moves to Friday if #93 slips.',
        '',
        '<script>alert(1)</script> is text, never a script.',
      ].join('\n'),
    }),
  },
};

/** The owner's bubble on the right, plain text. */
export const Owner: Story = {
  args: { message: ownerMessageFixture() },
};

/** Right-to-left text keeps its direction inside the bubble (`dir="auto"`). */
export const OwnerRtl: Story = {
  args: { message: ownerMessageFixture({ body: 'מה חדש בספרינט? #91' }) },
};

/** On its way: the spinner stands where the check will. */
export const OwnerSending: Story = {
  args: { message: ownerMessageFixture(), state: 'sending' },
};

/** Did not arrive: the text stays and Retry resends it under the same key. */
export const OwnerNotSent: Story = {
  args: { message: ownerMessageFixture(), state: 'failed' },
};
