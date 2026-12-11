import { provideRouter } from '@angular/router';
import {
  decisionEntryFixture,
  IMPORTED_DECISION,
  MARKUP_DECISION,
  PLAIN_DECISION,
  REPLACED_DECISION,
} from '@console/entities/decision-log';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { DecisionEntry } from './decision-entry';

interface Args {
  readonly entry: DecisionLogEntryDto;
  readonly terms: readonly string[];
  readonly member: boolean;
}

// The kit's story globals (`shared/ui/.storybook/stories.ts`), repeated as the other libs' stories do.
const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<StoryObj>;
const phoneViewport = {
  globals: { viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<StoryObj>;
const pultDay = { globals: { skin: 'pult', theme: 'light' } } satisfies Partial<StoryObj>;
const pultNight = { globals: { skin: 'pult', theme: 'dark' } } satisfies Partial<StoryObj>;

const meta: Meta<Args> = {
  title: 'Widgets/Decision entry',
  decorators: [
    applicationConfig({ providers: [provideRouter([])] }),
    moduleMetadata({ imports: [DecisionEntry] }),
  ],
  render: (args) => ({
    props: args,
    template: `
      <div style="max-width: calc(var(--card-min-w) * 2)">
        <tc-decision-entry [entry]="entry" [terms]="terms" [member]="member" />
      </div>
    `,
  }),
  args: { entry: decisionEntryFixture(), terms: [], member: false },
};

export default meta;
type Story = StoryObj<Args>;

/** #1327: an option-card decision; question 2 changed from the recommendation. */
export const OptionCard: Story = {};
/** One question with up to three options: shown open, no «Все варианты». */
export const OptionsOpen: Story = {
  args: {
    entry: decisionEntryFixture({
      questions: [
        {
          number: 1,
          text: 'Какое хранилище берём для превью?',
          options: [
            { letter: 'a', text: 'Cloudflare R2' },
            { letter: 'b', text: 'Свой SeaweedFS' },
          ],
          recommended: 'a',
          chosen: 'b',
        },
      ],
    }),
  },
};
/** A plain «go» typed on GitHub: no questions, no quote of the command itself. */
export const Plain: Story = { args: { entry: PLAIN_DECISION } };
/** An imported head-only hub answer: «импорт», the history line, a hidden secret, an unverified writer, no title. */
export const ImportedHeadOnly: Story = { args: { entry: IMPORTED_DECISION } };
/** Words with HTML and markdown render literally. */
export const LegacyMarkup: Story = { args: { entry: MARKUP_DECISION } };
/** A replaced decision: dashed edge, «Заменено» chip and the link to the later one. */
export const Replaced: Story = { args: { entry: REPLACED_DECISION } };
/** Search hits marked; a hit among the options opens «Все варианты». */
export const SearchHits: Story = { args: { terms: ['хранилище', 'seaweedfs'] } };
/** A member reads «Слова владельца». */
export const Member: Story = { args: { member: true } };
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
export const PultDay: Story = { ...pultDay };
export const PultNightPhone: Story = { globals: { ...pultNight.globals, ...phoneViewport.globals } };
