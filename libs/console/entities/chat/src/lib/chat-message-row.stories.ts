import type { Meta, StoryObj } from '@storybook/angular';
import type { ChatRunKind } from '@shared/contracts';
import { moduleMetadata } from '@storybook/angular';
import { ChatMessageRow, type ChatMessageView, type ChatSendState } from './chat-message-row';
import { ownerMessageFixture, pmMessageFixture } from './chat.fixture';

interface Args {
  readonly message: ChatMessageView;
  readonly state: ChatSendState;
  readonly commandWithFiles: ChatRunKind | null;
}

const meta: Meta<Args> = {
  title: 'Entities/Chat message',
  decorators: [moduleMetadata({ imports: [ChatMessageRow] })],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--log-max)">
        <tc-chat-message [message]="message" [state]="state" [commandWithFiles]="commandWithFiles" />
      </div>
    `,
  }),
  args: { message: pmMessageFixture(), state: 'sent', commandWithFiles: null },
};

export default meta;
type Story = StoryObj<Args>;

/** The PM's reply: name and time, the body as plain prose on the page, no bubble (#1643, design 1618). */
export const Pm: Story = {};

/** A reply with a heading at the reading size — never a page title — and a short list. */
export const PmHeading: Story = {
  args: {
    message: pmMessageFixture({
      body: [
        '### What changed since yesterday',
        '',
        'The board folders are done and the runner card is in review.',
        '',
        '- #88 waits for QA',
        '- #91 needs your go on the design',
      ].join('\n'),
    }),
  },
};

/** Nine links with descriptions: five rows and «Показать ещё 4», a real button that opens the rest. */
export const PmNineLinks: Story = {
  args: {
    message: pmMessageFixture({
      body: [
        'Where I read about it:',
        '',
        ...Array.from(
          { length: 9 },
          (_, i) =>
            `- [Source ${String(i + 1)}](https://example.org/notes/${String(i + 1)}) — what the page says, in one line`,
        ),
      ].join('\n'),
    }),
  },
};

/** A table scrolls in its own named box; code wraps on the phone instead of pushing the page sideways. */
export const PmTableAndCode: Story = {
  args: {
    message: pmMessageFixture({
      body: [
        'The runs of the week:',
        '',
        '| Day | Runs | Finished | Failed | Longest step | Runner | Notes on what happened that day |',
        '| --- | ---: | -------: | -----: | -----------: | ------ | ------------------------------- |',
        '| Monday | 4 | 4 | 0 | 12 min | mac-mini | Sprint start |',
        '| Tuesday | 6 | 5 | 1 | 31 min | mac-mini | One lost lease |',
        '| Wednesday | 3 | 3 | 0 | 9 min | actions | — |',
        '',
        'The command that reproduces it:',
        '',
        '```',
        'npx nx run-many -t lint test build -p console,api --parallel=1 --output-style=static --skip-nx-cache',
        '```',
      ].join('\n'),
    }),
  },
};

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

/** The owner's words at the end of the line on the sunken colour, plain text. */
export const Owner: Story = {
  args: { message: ownerMessageFixture() },
};

/** Right-to-left text keeps its direction (`dir="auto"`). */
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

/** A command word sent with a file is a message for the PM, and the line under it says so (#1555). */
export const OwnerCommandWithFiles: Story = {
  args: { message: ownerMessageFixture({ body: 'пауза' }), commandWithFiles: 'team.pause' },
};
