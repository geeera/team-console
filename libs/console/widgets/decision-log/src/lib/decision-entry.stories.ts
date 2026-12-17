import { provideRouter } from '@angular/router';
import {
  decisionEntryFixture,
  EDITED_DECISION,
  IMPORTED_DECISION,
  MARKUP_DECISION,
  PLAIN_DECISION,
  REPLACED_DECISION,
  REPLACED_HIDDEN_DECISION,
  REPLACING_DECISION,
  type DecisionLogViewer,
} from '@console/entities/decision-log';
import type { DecisionLogEntryDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { DecisionEntry } from './decision-entry';

interface Args {
  readonly entry: DecisionLogEntryDto;
  readonly terms: readonly string[];
  readonly viewer: DecisionLogViewer;
  readonly canMark: boolean;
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
        <tc-decision-entry [entry]="entry" [terms]="terms" [viewer]="viewer" [canMark]="canMark" />
      </div>
    `,
  }),
  args: { entry: decisionEntryFixture(), terms: [], viewer: 'owner', canMark: false },
  argTypes: { viewer: { control: 'inline-radio', options: ['owner', 'member', 'unknown'] } },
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
/** #1327 S5: the later decision of a linked pair, «Заменяет решение от …». */
export const Replacing: Story = { args: { entry: REPLACING_DECISION } };
/** TD4: replaced by an entry this member may not see — the mark without any link, date or id. */
export const ReplacedHidden: Story = { args: { entry: REPLACED_HIDDEN_DECISION, viewer: 'member' } };
/** The owner's quiet «Отметить как заменённое», last in the entry. */
export const OwnerCanMark: Story = { args: { canMark: true } };
export const OwnerCanMarkPhone: Story = { args: { canMark: true }, ...phoneViewport };
/** Search hits marked; a hit among the options opens «Все варианты». */
export const SearchHits: Story = { args: { terms: ['хранилище', 'seaweedfs'] } };
/** A member reads «Слова владельца». */
export const Member: Story = { args: { viewer: 'member' } };
/** #1445: the role is not read yet — neither «Ваши слова» nor «Слова владельца», no «без вида» chip. */
export const RoleUnknown: Story = { args: { viewer: 'unknown' } };
/** #1445: the GitHub comment was edited after the decision; the chip never says who edited it. */
export const EditedAfter: Story = { args: { entry: EDITED_DECISION } };
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
export const PultDay: Story = { ...pultDay };
export const PultNightPhone: Story = { globals: { ...pultNight.globals, ...phoneViewport.globals } };
