import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { DecisionLogApi, decisionEntryFixture } from '@console/entities/decision-log';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import { PROBLEM_TYPE_PREFIX, type DecisionLogEntryDto, type DecisionLogLinkDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { SupersedeSheet } from './supersede-sheet';

// The kit's story globals (`shared/ui/.storybook/stories.ts`), repeated as the other libs' stories do.
const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<StoryObj>;
const phoneViewport = {
  globals: { viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<StoryObj>;

const EARLIER = decisionEntryFixture({ id: 5, decidedAt: '2026-12-05T10:00:00.000Z', ownerSaid: 'Берём D1' });
const CANDIDATES: readonly DecisionLogEntryDto[] = [
  decisionEntryFixture({ id: 9, decidedAt: '2026-12-09T10:00:00.000Z', ownerSaid: 'Переходим на R2' }),
  decisionEntryFixture({
    id: 8,
    decidedAt: '2026-12-08T10:00:00.000Z',
    command: 'go',
    item: { number: 1330, key: 'TC-1330', title: 'Срок хранения превью', url: null },
    ownerSaid: 'Храним 30 дней',
    questions: null,
  }),
  EARLIER,
];

const problem = (status: number, slug: string, extensions: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extensions },
  });

type Answer = 'pending' | HttpErrorResponse | readonly DecisionLogEntryDto[];

/** The sheet's content as the kit `Sheet` shows it, its footer inline (as outside a sheet). */
function withAnswers(read: Answer, supersede: Answer = 'pending'): Partial<StoryObj> {
  const answer = async <T>(value: Answer, ok: () => T): Promise<T> => {
    if (value === 'pending') {
      return new Promise<T>(() => undefined);
    }
    if (value instanceof HttpErrorResponse) {
      throw value;
    }
    return ok();
  };
  return {
    decorators: [
      applicationConfig({
        providers: [
          provideRouter([]),
          { provide: DIALOG_DATA, useValue: { decision: EARLIER } },
          { provide: DialogRef, useValue: { close: () => undefined, disableClose: false } },
          {
            provide: DecisionLogApi,
            useValue: {
              list: async () =>
                answer(read, () => {
                  const decisions = Array.isArray(read) ? read : [];
                  return { decisions, next: null, prev: null, total: decisions.length };
                }),
              supersede: async (): Promise<DecisionLogLinkDto> =>
                answer(supersede, () => ({
                  id: 1,
                  decisionId: 5,
                  supersededBy: 9,
                  reason: '',
                  linkedAt: '2026-12-10T10:00:00.000Z',
                })),
            },
          },
        ],
      }),
    ],
  };
}

const meta: Meta<SupersedeSheet> = {
  title: 'Features/Supersede decision sheet',
  decorators: [moduleMetadata({ imports: [SupersedeSheet] })],
  render: () => ({
    template: `
      <div style="max-width: calc(var(--card-min-w) * 2); padding: var(--space-4); border: var(--border-w) solid var(--border); border-radius: var(--radius-lg)">
        <tc-supersede-sheet />
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<SupersedeSheet>;

const pickAndSubmit: Story['play'] = async ({ canvas, userEvent }) => {
  await userEvent.click(await canvas.findByRole('radio', { name: /Переходим на R2/ }));
  await userEvent.click(canvas.getByRole('button', { name: /^(Отметить|Mark)/ }));
};

/** UX §7.2: later decisions of the project, the same task first, nothing picked, «Отметить» refused with a hint. */
export const Candidates: Story = { ...withAnswers(CANDIDATES) };
/** One picked: «Отметить» is live. */
export const Picked: Story = {
  ...withAnswers(CANDIDATES),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('radio', { name: /Переходим на R2/ }));
  },
};
/** The mark is on its way: the button spins, the radios are locked. */
export const Sending: Story = { ...withAnswers(CANDIDATES, 'pending'), play: pickAndSubmit };
/** Reading the project's later decisions. */
export const Loading: Story = { ...withAnswers('pending') };
/** Nothing later in the project: say what to do first, only «Закрыть». */
export const NoneLater: Story = { ...withAnswers([EARLIER]) };
/** The project's decisions could not be read: retry in place. */
export const LoadFailed: Story = { ...withAnswers(new HttpErrorResponse({ status: 503 })) };
/** 409: already replaced — by what, as a link; only «Закрыть». */
export const AlreadyReplaced: Story = {
  ...withAnswers(
    CANDIDATES,
    problem(409, 'decision-link-exists', {
      supersededBy: 7,
      supersededByDecidedAt: '2026-12-07T10:00:00.000Z',
    }),
  ),
  play: pickAndSubmit,
};
/** 422: the pick is no longer later (a race) — the pick is cleared. */
export const NotLater: Story = {
  ...withAnswers(CANDIDATES, problem(422, 'decision-link-invalid', { field: 'supersededBy' })),
  play: pickAndSubmit,
};
/** Offline: the outcome is unknown, «Повторить» sends the same key. */
export const Offline: Story = {
  ...withAnswers(CANDIDATES, new HttpErrorResponse({ status: 0 })),
  play: pickAndSubmit,
};
export const Dark: Story = { ...withAnswers(CANDIDATES), ...darkTheme };
export const Phone: Story = { ...withAnswers(CANDIDATES), ...phoneViewport };
