import type { Meta, StoryObj } from '@storybook/angular';
import {
  ArtifactsCanvasProto,
  type CanvasDevice,
  type CanvasScenario,
  type CanvasView,
} from './artifacts-canvas-proto';
import type { ThemeMode } from './canvas-layout';
import type { EditorStart } from './live/live-editor';

// #780 design prototype: «Артефакты» as a canvas in the approved «Пульт» look of #781, over 213 real screens of
// docs/design (owner, 2026-12-03: «всё как рекомендовано» to Q1–Q9). Round 2 (owner: «Живые блоки», Q1–Q10 of the
// addendum): #781, #688 and #1042 have a live round of kit components on top; double-click one to edit it. No list view. Clickable: drag or two-finger scroll to pan,
// ⌘/Ctrl + scroll or pinch to zoom, J to jump, 1 / 2 to fit, double-click a screen to open it. Theme, motion and
// language come from the toolbar; the board is ink in both themes, the chrome around it follows the theme.

interface CanvasArgs {
  readonly device: CanvasDevice;
  readonly scenario: CanvasScenario;
  readonly initialView: CanvasView;
  readonly focusIssue: number | null;
  readonly initialZoom: 'fit' | 'map' | 'screen';
  readonly expandedIssue: number | null;
  readonly initialTheme: ThemeMode | null;
  readonly openOnStart: number | null;
  readonly intro: boolean;
  readonly showJump: boolean;
  readonly selectOnStart: number | null;
  readonly editIssue: number | null;
  readonly editStart: EditorStart;
  readonly editSample: boolean;
}

const meta: Meta<CanvasArgs> = {
  title: 'Design/780',
  component: ArtifactsCanvasProto,
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template: `
      <div [style.box-sizing]="'border-box'"
           [style.width]="device === 'phone' ? '375px' : '1440px'"
           [style.height]="device === 'phone' ? '812px' : '900px'"
           [style.position]="'relative'"
           [style.overflow]="'hidden'"
           [style.background]="'var(--bg)'">
        <tc-artifacts-canvas-proto
          [device]="device"
          [scenario]="scenario"
          [initialView]="initialView"
          [focusIssue]="focusIssue"
          [initialZoom]="initialZoom"
          [expandedIssue]="expandedIssue"
          [initialTheme]="initialTheme"
          [openOnStart]="openOnStart"
          [intro]="intro"
          [showJump]="showJump"
          [selectOnStart]="selectOnStart"
          [editIssue]="editIssue"
          [editStart]="editStart"
          [editSample]="editSample" />
      </div>`,
  }),
  args: {
    device: 'mac',
    scenario: 'loaded',
    initialView: 'canvas',
    focusIssue: null,
    initialZoom: 'fit',
    expandedIssue: null,
    initialTheme: null,
    openOnStart: null,
    intro: false,
    showJump: false,
    selectOnStart: null,
    editIssue: null,
    editStart: 'editing',
    editSample: false,
  },
  argTypes: {
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    scenario: { control: 'inline-radio', options: ['loaded', 'loading', 'empty', 'error', 'partial'] },
    editStart: { control: 'inline-radio', options: ['editing', 'composing', 'sent', 'applied'] },
    initialZoom: { control: 'inline-radio', options: ['fit', 'map', 'screen'] },
    initialTheme: { control: 'inline-radio', options: [null, 'light', 'dark', 'both'] },
  },
};
export default meta;

type Story = StoryObj<CanvasArgs>;
const dark = { globals: { theme: 'dark' } };
const phone = { device: 'phone' as const };

export const MacEntrance: Story = { name: 'Mac · вход: карта → ждут вас', args: { intro: true } };
export const Mac: Story = { name: 'Mac · холст', args: {} };
export const MacDark: Story = { name: 'Mac · холст, тёмная тема', ...dark, args: {} };
export const MacMap: Story = { name: 'Mac · вся карта', args: { initialZoom: 'map' } };
export const MacFeature: Story = {
  name: 'Mac · функция крупно',
  args: { focusIssue: 1042, selectOnStart: 1042 },
};
export const MacFeatureDark: Story = {
  name: 'Mac · функция крупно, тёмная тема',
  ...dark,
  args: { focusIssue: 1042, selectOnStart: 1042 },
};
export const MacBothThemes: Story = {
  name: 'Mac · светлые и тёмные рядом',
  args: { focusIssue: 766, initialTheme: 'both' },
};
export const MacRounds: Story = {
  name: 'Mac · раунды #781 раскрыты',
  args: { focusIssue: 781, expandedIssue: 781 },
};
export const MacDetail: Story = {
  name: 'Mac · детали экрана',
  args: { focusIssue: 781, initialZoom: 'screen' },
};
export const MacJump: Story = { name: 'Mac · перейти к…', args: { showJump: true } };
export const MacViewer: Story = { name: 'Mac · экран открыт', args: { focusIssue: 1042, openOnStart: 1042 } };
export const MacLoading: Story = { name: 'Mac · загрузка', args: { scenario: 'loading' } };
export const MacEmpty: Story = { name: 'Mac · дизайнов нет', args: { scenario: 'empty' } };
export const MacError: Story = { name: 'Mac · ошибка', ...dark, args: { scenario: 'error' } };
export const MacPartial: Story = { name: 'Mac · прочитано частично', args: { scenario: 'partial' } };

export const Phone: Story = { name: 'iPhone · холст', args: { ...phone } };
export const PhoneDark: Story = { name: 'iPhone · холст, тёмная тема', ...dark, args: { ...phone } };
export const PhoneFeature: Story = { name: 'iPhone · функция', args: { ...phone, focusIssue: 1042 } };
export const PhoneMap: Story = { name: 'iPhone · вся карта', args: { ...phone, initialZoom: 'map' } };
export const PhoneJump: Story = { name: 'iPhone · найти', args: { ...phone, showJump: true } };
export const PhoneViewer: Story = {
  name: 'iPhone · экран открыт',
  ...dark,
  args: { ...phone, focusIssue: 775, openOnStart: 775 },
};
export const PhoneLoading: Story = { name: 'iPhone · загрузка', args: { ...phone, scenario: 'loading' } };

// ───────────── «Живые блоки» (spec addendum, owner 2026-12-03) ─────────────

export const LiveBoard: Story = {
  name: 'Живые · холст: #781 вживую',
  args: { focusIssue: 781, selectOnStart: 781 },
};
export const LiveBoardDark: Story = {
  name: 'Живые · холст, тёмная тема',
  ...dark,
  args: { focusIssue: 688 },
};
export const LiveEdit: Story = { name: 'Живые · Правка #781', args: { editIssue: 781, editSample: true } };
export const LiveEditDark: Story = {
  name: 'Живые · Правка #781, тёмная тема',
  ...dark,
  args: { editIssue: 781, editSample: true },
};
export const LiveEditSettings: Story = { name: 'Живые · Правка #688 (настройки)', args: { editIssue: 688 } };
export const LiveSave: Story = {
  name: 'Живые · сохранить как правку',
  args: { editIssue: 781, editSample: true, editStart: 'composing' },
};
export const LiveApplied: Story = {
  name: 'Живые · агент применил правку',
  ...dark,
  args: { editIssue: 781, editSample: true, editStart: 'applied' },
};
export const LivePhone: Story = { name: 'Живые · iPhone: холст', args: { ...phone, focusIssue: 781 } };
export const LivePhoneEdit: Story = {
  name: 'Живые · iPhone: смотреть и комментировать',
  ...dark,
  args: { ...phone, editIssue: 1042 },
};
