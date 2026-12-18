import type { Meta, StoryObj } from '@storybook/angular';
import type { ChartTone } from './chart-tip';
import { ColumnChart, type ColumnChartColumn } from './column-chart';
import { HeatScale, HeatStrip } from './heat-strip';
import { LineChart, type LineChartPoint } from './line-chart';
import { RankedBars } from './ranked-bars';
import { StackedColumns, type StackedColumn } from './stacked-columns';
import { StageBars, type StageBarRow } from './stage-bars';

// The analytics chart presenters (#783 S3, S4) on their own, on the «Пульт» canvas, with the states their cards meet:
// a full series, a sparse one with gaps, a single bucket and the compact (phone) width. Every mark is a keyboard stop:
// tab into a chart to see its tooltip.

const night = (story: string): string =>
  `<div class="tc-night" style="padding: var(--space-6); background: var(--night-surface)">${story}</div>`;

const row = (label: string, values: readonly number[], items: number): StageBarRow => ({
  label,
  values,
  valueText: values.reduce((a, b) => a + b, 0).toFixed(1),
  aria: `${label}: ${items} items`,
  tip: [
    { tone: 'plan', label: 'Ожидание', value: `${String(values[0] ?? 0)} дн.` },
    { tone: 'build', label: 'Разработка', value: `${String(values[1] ?? 0)} дн.` },
    { tone: 'check', label: 'Проверка и доработка', value: `${String(values[2] ?? 0)} дн.` },
  ],
});

const STAGES: readonly StageBarRow[] = [
  row('3–8 нояб.', [0.4, 0.6, 0.9], 5),
  row('9–14 нояб.', [0.5, 0.7, 0.8], 6),
  row('15–20 нояб.', [0.3, 0.5, 1.2], 7),
  row('21–26 нояб.', [0.6, 0.4, 0.7], 5),
  row('27 нояб.–2 дек.', [0.2, 0.6, 0.5], 8),
];

export default { title: 'Widgets/Analytics charts' } satisfies Meta;

const stageBarsFullArgs = {
  label: 'Время от одобрения до слияния',
  rows: STAGES,
  tones: ['plan', 'build', 'check'] as const satisfies readonly ChartTone[],
};

export const StageBarsFull: StoryObj<StageBars> = {
  render: (args) => ({
    props: args,
    template: night(`<tc-stage-bars [label]="label" [rows]="rows" [tones]="tones" />`),
  }),
  args: stageBarsFullArgs,
};

export const StageBarsWithEmptyBuckets: StoryObj<StageBars> = {
  ...StageBarsFull,
  args: {
    ...stageBarsFullArgs,
    rows: [STAGES[0], row('9–14 нояб.', [0, 0, 0], 0), STAGES[2]].filter((r) => r !== undefined),
  },
};

export const StageBarsCompact: StoryObj<StageBars> = {
  render: (args) => ({
    props: args,
    template: night(
      `<div style="max-width: calc(var(--space-16) * 5.36)"><tc-stage-bars [label]="label" [rows]="rows" [tones]="tones" [isCompact]="true" /></div>`,
    ),
  }),
  args: stageBarsFullArgs,
};

const sprint = (n: number, done: number, carried: number, isStrong = false): ColumnChartColumn => ({
  label: `С${String(n)}`,
  value: done,
  outline: carried,
  valueText: String(done),
  isStrong,
  aria: `Спринт ${String(n)}: ${String(done)} готово, ${String(carried)} перенесено`,
  tip: [
    { tone: 'other', label: 'готово', value: String(done) },
    { tone: 'carry', label: 'перенесено', value: String(carried) },
  ],
});

export const ColumnsWithCarriedOver: StoryObj<ColumnChart> = {
  render: (args) => ({
    props: args,
    template: night(`<tc-column-chart [label]="label" [columns]="columns" tone="other" />`),
  }),
  args: { label: 'Влито по спринтам', columns: [sprint(3, 11, 2), sprint(4, 14, 3), sprint(5, 9, 0, true)] },
};

export const ColumnsSingle: StoryObj<ColumnChart> = {
  ...ColumnsWithCarriedOver,
  args: { label: 'Влито по спринтам', columns: [sprint(1, 4, 0, true)] },
};

const point = (label: string, value: number | null): LineChartPoint => ({
  label,
  value,
  aria: `${label}: ${value === null ? 'нет данных' : `${String(Math.round(value * 100))} %`}`,
  tip: [
    {
      tone: 'check',
      label: 'Возвраты после ревью',
      value: value === null ? '—' : `${String(Math.round(value * 100))} %`,
    },
  ],
});

const TICKS = [
  { value: 0, label: '0 %' },
  { value: 0.25, label: '25 %' },
  { value: 0.5, label: '50 %' },
];

export const LineFull: StoryObj<LineChart> = {
  render: (args) => ({
    props: args,
    template: night(
      `<tc-line-chart [label]="label" [points]="points" [max]="max" [ticks]="ticks" [endText]="endText" tone="check" />`,
    ),
  }),
  args: {
    label: 'Возвраты после ревью',
    points: [
      point('3–8', 0.18),
      point('9–14', 0.25),
      point('15–20', 0.14),
      point('21–26', 0.22),
      point('27–2', 0.2),
    ],
    max: 0.5,
    ticks: TICKS,
    endText: '20 %',
  },
};

export const LineWithGaps: StoryObj<LineChart> = {
  ...LineFull,
  args: {
    ...LineFull.args,
    points: [
      point('3–8', 0.18),
      point('9–14', null),
      point('15–20', 0.3),
      point('21–26', 0.22),
      point('27–2', null),
    ],
    endText: '22 %',
  },
};

export const RankedRows: StoryObj<RankedBars> = {
  render: (args) => ({
    props: args,
    template: night(
      `<div style="max-width: calc(var(--space-16) * 4.4)"><tc-ranked-bars [label]="label" [rows]="rows" tone="check" /></div>`,
    ),
  }),
  args: {
    label: 'Кто вернул',
    rows: [
      { name: 'QA', share: 1, valueText: '12 %', tip: [{ tone: 'check', label: 'Доля', value: '12 %' }] },
      { name: 'Ревью', share: 0.75, valueText: '9 %', tip: [{ tone: 'check', label: 'Доля', value: '9 %' }] },
      { name: 'Безопасность', share: 0.17, valueText: '2 %' },
    ],
  },
};

/** «По проектам»: the rows are buttons that narrow the scope. */
export const RankedRowsPickable: StoryObj<RankedBars> = {
  render: (args) => ({
    props: args,
    template: night(
      `<div style="max-width: calc(var(--space-16) * 4.4)"><tc-ranked-bars [label]="label" [rows]="rows" [isPickable]="true" tone="plan" /></div>`,
    ),
  }),
  args: {
    label: 'По проектам',
    rows: [
      { name: 'Team Console', share: 1, valueText: '318 $ · 77 %' },
      { name: 'Ledger', share: 0.3, valueText: '94 $ · 23 %' },
    ],
  },
};

/** The queue: the median with its area and the p90 over it, end labels kept apart. */
export const LineWithOverlay: StoryObj<LineChart> = {
  render: (args) => ({
    props: args,
    template: night(
      `<tc-line-chart [label]="label" [points]="points" [overlay]="overlay" [max]="max" [ticks]="ticks" [endText]="endText" tone="check" />`,
    ),
  }),
  args: {
    label: 'Ожидание в очереди',
    points: [point('3–8', 3), point('9–14', 4), point('15–20', 11), point('21–26', 4), point('27–2', 3.5)],
    overlay: { values: [14, 15, 41, 15, 14], tone: 'plan', endText: 'p90 14' },
    max: 50,
    ticks: [0, 25, 50].map((value) => ({ value, label: String(value) })),
    endText: 'медиана 3,5',
  },
};

const spendColumn = (label: string, values: readonly number[]): StackedColumn => {
  const total = values.reduce((a, b) => a + b, 0);
  return {
    label,
    values,
    valueText: `${String(Math.round(total))} $`,
    aria: `${label}: ${String(Math.round(total))} $`,
    tip: [
      { tone: 'build', label: 'Разработка', value: `${String(values[0] ?? 0)} $` },
      { tone: 'check', label: 'Проверки', value: `${String(values[1] ?? 0)} $` },
      { tone: 'plan', label: 'Планирование', value: `${String(values[2] ?? 0)} $` },
      { tone: 'other', label: 'Прочее', value: `${String(values[3] ?? 0)} $` },
    ],
  };
};

export const StackedSpend: StoryObj<StackedColumns> = {
  render: (args) => ({
    props: args,
    template: night(`<tc-stacked-columns [label]="label" [columns]="columns" [tones]="tones" />`),
  }),
  args: {
    label: 'Расходы по работе команды',
    tones: ['build', 'check', 'plan', 'other'],
    columns: [
      spendColumn('3–8', [48, 22, 9, 4]),
      spendColumn('9–14', [70, 30, 12, 6]),
      spendColumn('15–20', [0, 0, 0, 0]),
      spendColumn('21–26', [150, 60, 30, 23]),
      spendColumn('27–2', [52, 30, 15, 8]),
    ],
  },
};

const week = (scale: number): number[][] =>
  Array.from({ length: 7 }, (_, day) =>
    Array.from({ length: 24 }, (_, hour) =>
      day < 5 && hour >= 9 && hour < 19 ? scale * ((hour % 4) / 3) : 0,
    ),
  );

export const HeatStrips: StoryObj<HeatStrip> = {
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [HeatScale] },
    template: night(
      `<tc-heat-scale label="0 — 60 мин в час" /><div style="max-width: calc(var(--space-16) * 4.4); margin-block-start: var(--space-3)"><tc-heat-strip [name]="name" [busyMinutes]="busyMinutes" [weekdays]="weekdays" [aria]="aria" [cellTip]="cellTip" /></div>`,
    ),
  }),
  args: {
    name: 'mac-mini',
    busyMinutes: week(60),
    weekdays: ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'],
    aria: 'mac-mini: больше всего занят во вт около 11:00, 60 мин в час.',
    cellTip: (day: number, hour: number, minutes: number) => ({
      title: `mac-mini · ${String(day)} ${String(hour)}:00`,
      rows: [{ tone: 'build' as const, label: 'Занято', value: `${String(minutes)} мин` }],
    }),
  },
};
