import { TEAM_CONFIG_SCHEMA, type TeamConfig, type TeamConfigChange } from '@shared/contracts';
import { isBudgetPath, ownerMoneyOf, teamConfigDiffSeenBy, teamConfigSeenBy } from './owner-money';

// #1419, #1428 (ADR 0013): money is the account owner's alone. These are the pure branches of the helpers the
// routes judge with `canManageProject`'s boolean (`project-cost.spec.ts` covers the service-token case, where that
// boolean is decided); here the owner/member split itself.

describe('ownerMoneyOf', () => {
  it('gives the owner every field', () => {
    expect(ownerMoneyOf({ costUsd: 12, monthlyUsd: 300 }, true)).toEqual({ costUsd: 12, monthlyUsd: 300 });
  });

  it('gives a member no keys at all — not even a null or a zero', () => {
    expect(ownerMoneyOf({ costUsd: 0, monthlyUsd: null }, false)).toEqual({});
  });
});

describe('isBudgetPath', () => {
  it.each(['budget', 'budget.monthly_usd', 'budget.anything'])('"%s" is a budget path', (path) => {
    expect(isBudgetPath(path)).toBe(true);
  });

  it.each(['language', 'cost.prompt_caching', 'budgetless', ''])('"%s" is not a budget path', (path) => {
    expect(isBudgetPath(path)).toBe(false);
  });
});

describe('teamConfigSeenBy', () => {
  const config: TeamConfig = {
    schema: TEAM_CONFIG_SCHEMA,
    language: 'en',
    budget: { monthly_usd: 300 },
  };

  it('leaves the owner’s document unchanged', () => {
    expect(teamConfigSeenBy(config, true)).toBe(config);
  });

  it('strips `budget` for a member and keeps every other key', () => {
    const seen = teamConfigSeenBy(config, false);
    expect(seen).toEqual({ schema: TEAM_CONFIG_SCHEMA, language: 'en' });
    expect(Object.keys(seen)).not.toContain('budget');
  });
});

describe('teamConfigDiffSeenBy', () => {
  const diff: readonly TeamConfigChange[] = [
    { path: 'budget.monthly_usd', from: 300, to: 450 },
    { path: 'language', to: 'en' },
  ];

  it('leaves the owner’s diff unchanged', () => {
    expect(teamConfigDiffSeenBy(diff, true)).toBe(diff);
  });

  it('marks a member’s budget entries `ownerOnly`, with no `from`/`to`, and leaves the rest untouched', () => {
    expect(teamConfigDiffSeenBy(diff, false)).toEqual([
      { path: 'budget.monthly_usd', ownerOnly: true },
      { path: 'language', to: 'en' },
    ]);
  });
});
