import { provideRouter } from '@angular/router';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { ImportDecisions } from './import-decisions';
import {
  IMPORT_DONE_STATS,
  importRunFixture,
  importScreenProviders,
  type ImportScreenFixture,
} from './import-decisions.fixtures';

const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<StoryObj>;
const phoneViewport = {
  globals: { viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<StoryObj>;

function screen(fixture: ImportScreenFixture): Partial<StoryObj> {
  return { decorators: [applicationConfig({ providers: importScreenProviders(fixture) })] };
}

const meta: Meta<ImportDecisions> = {
  title: 'Features/Import decisions',
  decorators: [
    applicationConfig({ providers: [provideRouter([])] }),
    moduleMetadata({ imports: [ImportDecisions] }),
  ],
  render: () => ({ template: `<tc-import-decisions />` }),
};

export default meta;
type Story = StoryObj<ImportDecisions>;

const PROGRESS: ImportScreenFixture = {
  runs: {
    'team-console': importRunFixture('team-console', {}, { read: 120, imported: 31, pages: 2 }),
    landing: importRunFixture('landing', { state: 'queued' }),
  },
};
const DONE: ImportScreenFixture = {
  runs: {
    'team-console': importRunFixture('team-console', { state: 'done' }, IMPORT_DONE_STATS),
    landing: importRunFixture('landing', { state: 'done' }, { read: 12, imported: 3 }),
  },
};

/** §8.1: the facts and the projects, every GitHub project ticked; a console-tracker project has no box. */
export const Start: Story = { ...screen({}) };
/** §8.2: one project reading, one queued. */
export const Progress: Story = { ...screen(PROGRESS) };
/** §8.2: GitHub's rate limit paused a run; it resumes by itself at the time shown. */
export const RateLimited: Story = {
  ...screen({
    runs: {
      'team-console': importRunFixture(
        'team-console',
        { notBefore: '2099-01-01T10:42:00.000Z' },
        { read: 300, imported: 80 },
      ),
    },
  }),
};
/** §8.2: a run stopped with a reason; «Продолжить» resumes from the saved point. */
export const Stopped: Story = {
  ...screen({
    runs: {
      'team-console': importRunFixture(
        'team-console',
        { state: 'failed', error: 'stopped' },
        { read: 120, imported: 31 },
      ),
      landing: importRunFixture('landing', { state: 'failed', error: 'no-access' }),
    },
  }),
};
/** §8.3: the summary, the skipped reasons and the comments to re-answer by hand. */
export const Done: Story = { ...screen(DONE) };
/** §8.4: a member reaching the URL. */
export const MemberOnly: Story = { ...screen({ owner: false }) };
export const ProgressDark: Story = { ...screen(PROGRESS), ...darkTheme };
export const DonePhone: Story = { ...screen(DONE), ...phoneViewport };
