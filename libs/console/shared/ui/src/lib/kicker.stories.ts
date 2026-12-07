import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport } from '../../.storybook/stories';
import { Ledger, LedgerRow } from './ledger/ledger';
import { PickerButton } from './picker-button/picker-button';
import { Stat, Stats } from './stat/stat';

/**
 * #1145 S5: the global `.tc-kicker` over a ledger and a row of stat tiles. The ledger's labels are the same kicker,
 * a picked row is as tall as a plain one, and the picked value starts on the plain values' edge (S3).
 */
const page = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); max-width: var(--task-pane-w)">
    <p class="tc-kicker" style="margin: 0">{{ 'stories.stat.runs' | transloco }}</p>
    <dl tc-stats>
      <div tc-stat [label]="'stories.stat.done' | transloco">{{ 'stories.stat.doneValue' | transloco }}</div>
      <div tc-stat [label]="'stories.stat.prs' | transloco">2</div>
      <div tc-stat [label]="'stories.stat.ci' | transloco" tone="success">{{ 'stories.stat.green' | transloco }}</div>
    </dl>
    <p class="tc-kicker" style="margin: var(--space-3) 0 0">{{ 'stories.ledger.status' | transloco }}</p>
    <dl tc-ledger>
      <div tc-ledger-row [label]="'stories.ledger.status' | transloco">
        <button tc-picker type="button" [field]="'stories.ledger.status' | transloco"
          [value]="'stories.ledger.approved' | transloco"></button>
      </div>
      <div tc-ledger-row [label]="'stories.ledger.sprint' | transloco">
        <button tc-picker type="button" [field]="'stories.ledger.sprint' | transloco"
          [value]="'stories.ledger.sprintValue' | transloco"></button>
      </div>
      <div tc-ledger-row [label]="'stories.ledger.tier' | transloco">{{ 'stories.ledger.standard' | transloco }}</div>
      <div tc-ledger-row [label]="'stories.ledger.longLabel' | transloco">{{ 'stories.ledger.longValue' | transloco }}</div>
    </dl>
  </div>
`;

const meta: Meta = {
  title: 'Kit/Kicker',
  decorators: [moduleMetadata({ imports: [Ledger, LedgerRow, PickerButton, Stat, Stats, TranslocoPipe] })],
  render: () => ({ template: page }),
};

export default meta;
type Story = StoryObj;

export const WithLedgerAndStats: Story = {};
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
