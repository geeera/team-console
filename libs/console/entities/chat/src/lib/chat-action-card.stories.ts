import { provideRouter } from '@angular/router';
import type { ChatActionDto, ChatActionViewState } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { ChatActionCard } from './chat-action-card';
import type { ChatFailure } from './chat-failure';
import { ChatMessageRow } from './chat-message-row';
import type { ChatActionTap } from './chat.store';
import {
  chatActionFixture,
  chatDecisionCardFixture,
  chatDecisionFixture,
  pmMessageFixture,
} from './chat.fixture';

interface Args {
  readonly action: ChatActionDto;
  readonly state: ChatActionViewState;
  readonly canAct: boolean;
  readonly tap: ChatActionTap | null;
  readonly failure: ChatFailure | null;
}

const REPLY = pmMessageFixture({ body: 'Завести задачу? Ответьте «да» или нажмите на карточке.' });
const EXECUTED = chatActionFixture({ state: 'executed', link: { itemKey: 'TC-14' }, matchedWord: 'заведи' });

const meta: Meta<Args> = {
  title: 'Entities/Chat action card',
  decorators: [
    applicationConfig({ providers: [provideRouter([])] }),
    moduleMetadata({ imports: [ChatMessageRow, ChatActionCard] }),
  ],
  render: (args) => ({
    props: { ...args, reply: REPLY },
    template: `
      <div style="max-width: var(--log-max)">
        <tc-chat-message [message]="reply">
          <tc-chat-action-card
            [action]="action"
            [state]="state"
            slug="team-console"
            [canAct]="canAct"
            [tap]="tap"
            [failure]="failure"
          />
        </tc-chat-message>
      </div>
    `,
  }),
  args: { action: chatActionFixture(), state: 'proposed', canAct: true, tap: null, failure: null },
};

export default meta;
type Story = StoryObj<Args>;

/** A proposal to create a task: every field, the PM's words marked as theirs, a yes that names the action. */
export const Proposed: Story = {};

/** The same card for a member of the account: read only, no buttons. */
export const ProposedMember: Story = { args: { canAct: false } };

/** The tap is on its way: both buttons stay focusable and say they are busy. */
export const Confirming: Story = { args: { tap: 'confirm' } };

/** A refused tap a second one may get past: the reason in the card, with Retry. */
export const Conflict: Story = {
  args: {
    failure: { kind: 'action-conflict', slug: 'chat-action-conflict', field: null, retryAfterSeconds: null },
  },
};

/** An edit of an item: new values only, the item's key linked to its task. */
export const ProposedEdit: Story = {
  args: {
    action: chatActionFixture({
      kind: 'item.edit',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: { title: 'Board export to CSV' },
      change: { severity: 'high' },
    }),
  },
};

/** A plan: the sprint as the console words it. */
export const ProposedPlan: Story = {
  args: {
    action: chatActionFixture({
      kind: 'item.plan',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: null,
      change: { sprint: 4 },
    }),
  },
};

/** The PM had attached files before it: the card says so, folds nothing and is confirmed by its button alone. */
export const ProposedFromFiles: Story = {
  args: {
    action: chatActionFixture({
      fromFiles: true,
      confirmWith: 'tap',
      text: {
        title: 'The export button does nothing',
        body: Array.from(
          { length: 10 },
          (_, index) => `${String(index + 1)}. The picture shows the board with the button pressed.`,
        ).join('\n'),
      },
    }),
  },
};

/** The same with no words of the PM: a plan. */
export const ProposedPlanFromFiles: Story = {
  args: {
    action: chatActionFixture({
      kind: 'item.plan',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: null,
      change: { sprint: 4 },
      fromFiles: true,
      confirmWith: 'tap',
    }),
  },
};

/** A long note folds, and the control says how long it is. */
export const ProposedLongNote: Story = {
  args: {
    action: chatActionFixture({
      kind: 'comment.note',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      change: {},
      text: {
        body: Array.from(
          { length: 12 },
          (_, index) =>
            `${String(index + 1)}. The owner asked for the export to include archived items as well.`,
        ).join('\n'),
      },
    }),
  },
};

/** A planted tag and markdown in the PM's title stay text. */
export const PlantedMarkup: Story = {
  args: {
    action: chatActionFixture({
      text: {
        title: '<img src=x onerror=alert(1)> **Export** [link](javascript:alert(1))',
        body: '# Not a heading',
      },
    }),
  },
};

/** A kind only the console confirms: no yes here, only no. */
export const ConsoleOnly: Story = {
  args: {
    action: chatActionFixture({
      kind: 'item.close',
      target: { item: 3 },
      confirmWith: 'console',
      text: null,
      change: {},
    }),
  },
};

/** Done: a compact receipt with its mark, the state line and the link to the task; the fields behind Details. */
export const Executed: Story = { args: { action: EXECUTED, state: 'executed' } };

/** Out of date: the item moved or the PM proposed something else; nothing was done. */
export const Stale: Story = { args: { action: chatActionFixture({ state: 'stale' }), state: 'stale' } };

/** The owner said no. */
export const Dismissed: Story = {
  args: { action: chatActionFixture({ state: 'dismissed' }), state: 'dismissed' },
};

/** Thirty minutes passed without an answer. */
export const Expired: Story = { args: { state: 'expired' } };

/** A plain approve: the whole task text it releases, and what follows (#1553 slice 4). */
export const DecisionApprove: Story = { args: { action: chatDecisionFixture() } };

/** An approve that answers questions: each question with the chosen option; only the button confirms it. */
export const DecisionAnswers: Story = {
  args: {
    action: chatDecisionFixture({
      confirmWith: 'tap',
      change: { choices: [{ number: 1, letter: 'b' }] },
      decision: chatDecisionCardFixture({
        section: 'question',
        isPlainApprove: false,
        questions: [
          { number: 1, text: 'Which storage do we use?', chosen: { letter: 'b', text: 'Self-hosted' } },
        ],
      }),
    }),
  },
};

/** The owner's yes waits ten seconds before it is sent. */
export const DecisionHeld: Story = { args: { action: chatDecisionFixture(), held: true } };

/** A reject with the owner's own reason. */
export const DecisionReject: Story = {
  args: {
    action: chatDecisionFixture({
      kind: 'decision.reject',
      decision: chatDecisionCardFixture({
        isPlainApprove: false,
        reason: 'Не в этом квартале: пока не окупится',
        itemBody: null,
      }),
    }),
  },
};

/** The task was decided elsewhere first: nothing was recorded twice. */
export const DecisionStale: Story = {
  args: {
    action: chatDecisionFixture({ state: 'stale', decision: null, confirmWith: null }),
    state: 'stale',
  },
};

/** The task moved while the card is open: it cannot say what it decides, so only «not now» is left. */
export const DecisionMoved: Story = {
  args: { action: chatDecisionFixture({ decision: null, confirmWith: null }) },
};
