import { describe, expect, it } from 'vitest';
import type { OwnerCategory } from '@shared/contracts';
import { kindOf } from './kind';
import { canSeeDecision, visibilitySqlOf } from './visibility';

const KINDS: readonly (OwnerCategory | null)[] = [
  'money',
  'scope',
  'release',
  'access',
  'legal',
  'design',
  null,
];

describe('canSeeDecision (Q2 a)', () => {
  it('shows the owner every kind, the unknown one included', () => {
    expect(KINDS.filter((kind) => canSeeDecision('owner', kind))).toEqual(KINDS);
  });

  it('shows a member scope and design only, never an entry without a kind', () => {
    expect(KINDS.filter((kind) => canSeeDecision('member', kind))).toEqual(['scope', 'design']);
  });
});

describe('visibilitySqlOf', () => {
  it('binds the owned accounts and keeps the member term', () => {
    expect(visibilitySqlOf(['acc-1', 'acc-2'], 3)).toEqual({
      sql: "(d.account_id IN (?3, ?4) OR d.kind IN ('scope', 'design'))",
      binds: ['acc-1', 'acc-2'],
    });
  });

  it('is the member term alone for a caller who owns nothing', () => {
    expect(visibilitySqlOf([], 1, 'log')).toEqual({ sql: "(log.kind IN ('scope', 'design'))", binds: [] });
  });
});

describe('kindOf', () => {
  it('is the strictest category: anything but scope wins', () => {
    expect(kindOf(['scope', 'money'])).toBe('money');
    expect(kindOf(['scope'])).toBe('scope');
    expect(kindOf([])).toBeNull();
  });
});
