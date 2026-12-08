import { rankedLeaderOf, rankedTipTextOf, type RankedBarRow } from './ranked-bars';

const row = (name: string, share: number, extra: Partial<RankedBarRow> = {}): RankedBarRow => ({
  name,
  share,
  valueText: `${Math.round(share * 100)} %`,
  ...extra,
});

describe('rankedLeaderOf', () => {
  it('picks the longest bar wherever it is in the list', () => {
    expect(rankedLeaderOf([row('QA', 0.2), row('Ревью', 0.6), row('Безопасность', 0.4)])?.name).toBe('Ревью');
  });

  it('keeps the first of a tie', () => {
    expect(rankedLeaderOf([row('a', 0.5), row('b', 0.5)])?.name).toBe('a');
  });

  it('has no leader when no row has a bar, or there are no rows', () => {
    expect(rankedLeaderOf([row('a', 0), row('b', 0)])).toBeNull();
    expect(rankedLeaderOf([])).toBeNull();
  });
});

describe('rankedTipTextOf', () => {
  it('reads the tooltip facts other than the value already spoken', () => {
    const tip = [
      { tone: 'check' as const, label: 'С первого раза', value: '80 %' },
      { tone: null, label: 'PR', value: '12' },
    ];
    expect(rankedTipTextOf(row('Opus', 0.8, { tip }))).toBe('PR: 12');
  });

  it('is empty when the tooltip only repeats the value, or there is none', () => {
    expect(rankedTipTextOf(row('QA', 0.2, { tip: [{ tone: 'check', label: 'Доля', value: '20 %' }] }))).toBe(
      '',
    );
    expect(rankedTipTextOf(row('QA', 0.2))).toBe('');
  });
});
