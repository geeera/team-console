import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport } from '../../.storybook/stories';
import { Button, IconButton } from './button/button';
import { Field, FieldControl } from './field/field';
import { Icon } from './icon/icon';
import { PickerButton } from './picker-button/picker-button';
import { Segment, SegmentedRadio } from './segmented/segmented';

/**
 * #1145: every kind of control in one row. On a Mac they share --control-h (36px, the sm button 28px); at the
 * phone width every one of them is the 44px tap target. A control that stands out of the row has its own height.
 */
const row = `
  <div style="display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--space-2)">
    <button tc-button variant="primary" type="button">{{ 'stories.button.approve' | transloco }}</button>
    <button tc-button type="button">{{ 'stories.button.later' | transloco }}</button>
    <button tc-button size="sm" type="button">{{ 'stories.button.small' | transloco }}</button>
    <button tc-icon-button type="button" [attr.aria-label]="'stories.density.more' | transloco">
      <tc-icon name="more" />
    </button>
    <tc-field [label]="'stories.density.search' | transloco" [required]="false" [optionalHint]="false">
      <input tcInput type="search" name="density-search" />
    </tc-field>
    <button tc-picker type="button" [field]="'stories.ledger.status' | transloco"
      [value]="'stories.ledger.approved' | transloco"></button>
    <fieldset tc-segmented [legend]="'stories.segmented.kind' | transloco">
      <label tc-segment><input type="radio" name="density-kind" value="feature" checked />{{ 'stories.segmented.feature' | transloco }}</label>
      <label tc-segment><input type="radio" name="density-kind" value="bug" />{{ 'stories.segmented.bug' | transloco }}</label>
    </fieldset>
  </div>
`;

const meta: Meta = {
  title: 'Kit/Density',
  decorators: [
    moduleMetadata({
      imports: [
        Button,
        IconButton,
        Field,
        FieldControl,
        Icon,
        PickerButton,
        Segment,
        SegmentedRadio,
        TranslocoPipe,
      ],
    }),
  ],
  render: () => ({ template: row }),
};

export default meta;
type Story = StoryObj;

export const OneRow: Story = {};
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
