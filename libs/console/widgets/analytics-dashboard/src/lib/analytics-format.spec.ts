import type { KpiDelta } from '@console/entities/analytics';
import { AnalyticsFormat, type Translate } from './analytics-format';

/** Echoes the key and its params, so the spec reads which copy was asked for. */
const t: Translate = (key, params) =>
  params === undefined
    ? key
    : `${key}(${Object.entries(params)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(',')})`;

const ru = new AnalyticsFormat(t, 'ru', 'Europe/Moscow');
const en = new AnalyticsFormat(t, 'en', 'UTC');

const delta = (partial: Partial<KpiDelta>): KpiDelta => ({
  kind: 'relative',
  direction: 'down',
  tone: 'good',
  magnitude: 0.12,
  ...partial,
});

describe('AnalyticsFormat', () => {
  it('formats numbers, money and rates in the reader’s language', () => {
    expect(ru.number(1234)).toBe('1 234');
    expect(en.usd(412.4)).toBe('$412');
    expect(ru.percent(0.21)).toBe('21 %');
    expect(en.percent(0.21)).toBe('21%');
  });

  it('sums up a ranked list by its leader, and says nothing when no row has a bar (#1221)', () => {
    const rows = [
      { name: 'QA', share: 0.25, valueText: '1 %' },
      { name: 'Ревью', share: 1, valueText: '4 %' },
    ];
    expect(ru.rankedSummary(rows)).toBe('analytics.srRanked(name=Ревью,value=4 %)');
    expect(ru.rankedSummary(rows.map((row) => ({ ...row, share: 0 })))).toBe('');
  });

  it('turns hours into days', () => {
    expect(en.days(43.2)).toBe('analytics.unit.days(n=1.8)');
  });

  it('labels a day bucket with its weekday in the answer’s zone, not the browser’s', () => {
    // 21:00 UTC on 29 Nov is already Monday 30 Nov in Moscow.
    const bucket = { from: '2026-11-29T21:00:00.000Z', to: '2026-11-30T21:00:00.000Z' };
    expect(ru.bucketLabel(bucket, 1, false)).toBe('пн, 30');
    expect(ru.bucketLabel(bucket, 1, true)).toBe('30');
  });

  it('labels a span by its first and last day, the end being exclusive', () => {
    const bucket = { from: '2026-11-24T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' };
    // ICU puts thin spaces around the range dash; compare the words, not the spacing.
    const words = (value: string): string => value.replace(/\s+/gu, ' ');
    expect(words(en.bucketLabel(bucket, 6, false))).toBe('24 – 29 Nov');
    expect(words(en.bucketLabel(bucket, 6, true))).toBe('29 Nov');
    expect(words(en.bucketSpan(bucket, 6))).toBe('24 – 29 Nov');
  });

  it('counts a tile up from zero and shows a dash for nothing measured', () => {
    expect(en.kpiValue({ id: 'merged', value: 38, isFloor: false }, 0.5)).toBe('19');
    expect(en.kpiValue({ id: 'rework', value: 0.2, isFloor: false })).toBe('20%');
    expect(en.kpiValue({ id: 'lead', value: null, isFloor: false })).toBe('—');
  });

  it('words a delta with an arrow and a word, never by tone alone', () => {
    expect(en.delta('spend', delta({}), '30d')).toEqual({
      arrow: 'arrow-down',
      text: '12% · analytics.delta.less',
      sr: 'analytics.delta.sr(word=analytics.delta.less,delta=12%,compare=analytics.compare.30d)',
    });
    expect(
      en.delta('rework', delta({ kind: 'points', direction: 'up', tone: 'bad', magnitude: 3 }), '7d'),
    ).toMatchObject({ arrow: 'arrow-up', text: 'analytics.unit.points(n=3) · analytics.delta.worse' });
    expect(en.delta('lead', delta({ kind: 'days', magnitude: 0.4 }), '30d')).toMatchObject({
      arrow: 'arrow-down',
      text: 'analytics.unit.days(n=0.4) · analytics.delta.faster',
    });
    expect(
      en.delta('spend', delta({ kind: 'absolute', direction: 'up', tone: 'bad', magnitude: 5 }), '7d'),
    ).toMatchObject({ arrow: 'arrow-up', text: '$5 · analytics.delta.more' });
  });

  it('says «no change» for a flat delta', () => {
    expect(
      en.delta('merged', delta({ direction: 'flat', tone: 'neutral', magnitude: 0 }), '90d'),
    ).toMatchObject({
      arrow: 'arrow-right',
      text: 'analytics.delta.same',
    });
  });

  it('names a known model as the team settings do and leaves any other id as it is', () => {
    expect(en.model('claude-opus-5-5')).toBe('teamConfig.model.opus');
    expect(en.model('claude-next')).toBe('claude-next');
  });

  it('writes money with cents and minutes', () => {
    expect(en.usdCents(9.4)).toBe('$9.40');
    expect(en.usdCents(31.356)).toBe('$31.36');
    expect(en.minutes(3.5, 1)).toBe('analytics.unit.minutes(n=3.5)');
  });

  it('names weekdays Monday first and hours in the reader’s language, whatever the zone', () => {
    expect(en.weekdays()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(ru.weekdays()[0]).toBe('пн');
    expect(ru.hour(14)).toBe('14:00');
    expect(en.hour(0)).toBe('00:00');
  });

  it('names a runner for the owner and numbers it for anyone else', () => {
    const runner = { key: 'r2', busyMinutes: [], peak: 1 };
    expect(en.runner({ ...runner, name: 'mac-mini' })).toBe('mac-mini');
    expect(en.runner({ ...runner, name: null })).toBe('analytics.capacity.runnerN(n=2)');
    expect(en.runner({ ...runner, key: 'odd', name: null })).toBe('analytics.capacity.runnerN(n=odd)');
  });
});
