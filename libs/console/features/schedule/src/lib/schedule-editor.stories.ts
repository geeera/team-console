import type { ScheduleDto } from '@shared/contracts';
import { ScheduleApi, scheduleFixture } from '@console/entities/schedule';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { ScheduleEditor } from './schedule-editor';

interface Args {
  readonly schedule: ScheduleDto;
}

/** A `ScheduleApi` that answers the story's schedule and echoes a save, so the controls can be tried. */
const apiOf = (schedule: ScheduleDto) => ({
  read: async () => ({ ok: true, value: schedule }) as const,
  save: async (_slug: string, input: Partial<ScheduleDto>) =>
    ({ ok: true, value: { ...schedule, ...input } }) as const,
});

const meta: Meta<Args> = {
  title: 'Features/Schedule/Editor',
  decorators: [moduleMetadata({ imports: [ScheduleEditor] })],
  render: (args) => ({
    props: args,
    template: `<div style="max-width: var(--task-pane-w)"><tc-schedule-editor slug="team-console" /></div>`,
  }),
  args: { schedule: scheduleFixture() },
};

export default meta;
type Story = StoryObj<Args>;

const story = (schedule: ScheduleDto): Story => ({
  args: { schedule },
  decorators: [applicationConfig({ providers: [{ provide: ScheduleApi, useValue: apiOf(schedule) }] })],
});

/** On, weekdays at 23:15 Kyiv time, under an API key. */
export const On = story(scheduleFixture());
/** Off with no times: the default of a new project. */
export const Off = story(scheduleFixture({ enabled: false, entries: [], nextFireAt: null }));
/** A subscription: the note above the times; switching on asks for consent. */
export const Subscription = story(
  scheduleFixture({ enabled: false, accessSource: 'subscription', nextFireAt: null }),
);
/** The last slot was skipped because the team was paused. */
export const Skipped = story(
  scheduleFixture({
    last: { slotAt: '2026-12-02T21:15:00.000Z', firedAt: '2026-12-02T21:16:00.000Z', outcome: 'paused' },
  }),
);
/** #1734: the connected runner's release runs no team steps yet. */
export const StartRefused = story(scheduleFixture({ startRefused: true }));
/** A member: the times as text. */
export const Member = story(scheduleFixture({ canManage: false }));
