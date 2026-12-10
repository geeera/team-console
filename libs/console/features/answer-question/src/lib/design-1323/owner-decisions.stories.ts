import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { ProtoOwnerDecisions, type Scene } from './owner-decisions.proto';

// #1323 design prototype (UX spec on the issue): option cards, the category confirmation, «Ответить по очереди» and
// the push, on the console's own kit. Every state is a story; the phone and the Mac come from the viewport (the kit
// Sheet is a bottom sheet / full layer under 520 px and a dialog above), theme, skin («Пульт» is the default skin),
// motion and language from the toolbar.

const meta: Meta<ProtoOwnerDecisions> = {
  title: 'Design/1323 Owner decisions',
  component: ProtoOwnerDecisions,
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
  parameters: { layout: 'fullscreen' },
  argTypes: { scene: { control: false } },
};
export default meta;

type Story = StoryObj<ProtoOwnerDecisions>;

const scene = (name: Scene): Story => ({ args: { scene: name } });

/** §2: recommended options preselected, «Как рекомендовано» one tap. */
export const OptionCard = scene('card');
/** §2.3: question 2 changed — «Изменено», «Вернуть (a)», the summary and «Ответить так». */
export const ChangedChoice = scene('changed');
/** §6.2: the first tap sets pending; every control is aria-disabled. */
export const Sending = scene('sending');
/** §2.5: the ink stamp, held 900 ms. */
export const Stamp = scene('stamp');
/** §2.5 + §5: the receipt «Решено», with «Ещё ждут: 4 — ответить по очереди». */
export const Receipt = scene('receipt');
/** §6.1: the server refused a stale revision; current text, selection reset, comment kept. */
export const QuestionChanged = scene('question-changed');
/** §6.1: answered elsewhere. */
export const AlreadyAnswered = scene('already-answered');
/** §6.3: offline; the choices and the comment are kept, «Повторить» resends the same request. */
export const Offline = scene('offline');
/** §6.5: a member sees the read-only card. */
export const Member = scene('member');
/** §3: money — danger tone, effect, outcome, cost, the answer. */
export const ConfirmMoney = scene('confirm-money');
/** §3: access with a changed choice — «(рекомендовали (a))». */
export const ConfirmAccess = scene('confirm-access');
/** §3: legal — default tone. */
export const ConfirmLegal = scene('confirm-legal');
/** §3: release — default tone. */
export const ConfirmRelease = scene('confirm-release');
/** §5: the push action on a scope item — «Ответить как рекомендовано?», no effect line. */
export const ConfirmFromPush = scene('confirm-push');
/** §4.2: the queue, «2 из 5». */
export const Queue = scene('queue');
/** §4.3: the stamp in the queue before the next card. */
export const QueueStamp = scene('queue-stamp');
/** §4.4: closing with an unsent change. */
export const QueueLeave = scene('queue-leave');
/** §4.4: everything answered — the clear desk. */
export const QueueEndClear = scene('queue-end-clear');
/** §4.4: some skipped, and new items arrived meanwhile. */
export const QueueEndSkipped = scene('queue-end-skipped');
/** §5: Android — the «Как рекомендовано» action. */
export const PushAndroid = scene('push-android');
/** §5: iPhone — no actions; a tap opens the card. */
export const PushIos = scene('push-ios');
/** §5: desktop Chrome (action) beside macOS Safari (none). */
export const PushDesktop = scene('push-desktop');
