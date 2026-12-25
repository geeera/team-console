import type { Meta, StoryObj } from '@storybook/angular';
import { OwnerSummary, type OwnerSummaryState } from './owner-summary';

interface Args {
  readonly state: OwnerSummaryState;
  readonly retrying: boolean;
}

const meta: Meta<Args> = {
  title: 'Entities/Owner summary',
  component: OwnerSummary,
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: var(--measure)">
        <tc-owner-summary [state]="state" [retrying]="retrying" />
      </div>
    `,
  }),
  args: {
    state: {
      kind: 'text',
      text: 'Доска открывается быстрее: раньше она загружала задачи дважды, и список на секунду мигал. Теперь мигания нет. Других видимых изменений нет.',
      truncated: false,
    },
    retrying: false,
  },
};

export default meta;
type Story = StoryObj<Args>;

/** #1556 slice 2: the author's words, labelled as theirs. */
export const Text: Story = {};
/** Markup, a script tag, a javascript: link, an image and a bare URL show as the characters they are. */
export const HostileText: Story = {
  args: {
    state: {
      kind: 'text',
      text: '<script>alert(1)</script>\n[нажмите](javascript:alert(1))\n![i](https://evil.test/pixel.png)\nhttps://evil.test/phish',
      truncated: false,
    },
  },
};
/** Longer than 1,000 code points: cut on a character boundary, and said so. */
export const Cut: Story = {
  args: {
    state: { kind: 'text', text: `${'Длинный текст автора. '.repeat(45).slice(0, 999)}…`, truncated: true },
  },
};
/** Right-to-left text reads in its own direction. */
export const RightToLeft: Story = {
  args: { state: { kind: 'text', text: 'اللوحة تفتح أسرع الآن.', truncated: false } },
};
/** No `## For the owner` section, or an empty one. */
export const Missing: Story = { args: { state: { kind: 'missing' } } };
/** The read failed: not the same as missing, and the readiness card is untouched. */
export const Failed: Story = { args: { state: { kind: 'failed' } } };
export const Retrying: Story = { args: { state: { kind: 'failed' }, retrying: true } };
export const Loading: Story = { args: { state: { kind: 'loading' } } };
