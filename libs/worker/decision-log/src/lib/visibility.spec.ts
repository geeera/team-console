import { describe, expect, it } from 'vitest';
import type { OwnerCategory } from '@shared/contracts';
import { kindOf } from './kind';
import { canSeeDecision, isMemberVisibleKind, visibilitySqlOf, type DecisionViewerScope } from './visibility';

const KINDS: readonly (OwnerCategory | null)[] = [
  'money',
  'scope',
  'release',
  'access',
  'legal',
  'design',
  null,
];

const OWN = 'acc-own';
const JOINED = 'acc-joined';
const FOREIGN = 'acc-foreign';
const SCOPE: DecisionViewerScope = { ownedAccountIds: [OWN], memberAccountIds: [JOINED] };

describe('canSeeDecision (Q2 a, per account)', () => {
  it('shows the owner every kind of an owned account, the unknown one included', () => {
    expect(KINDS.filter((kind) => canSeeDecision(SCOPE, { accountId: OWN, kind }))).toEqual(KINDS);
  });

  it('shows a member scope and design only, never an entry without a kind', () => {
    expect(KINDS.filter((kind) => canSeeDecision(SCOPE, { accountId: JOINED, kind }))).toEqual([
      'scope',
      'design',
    ]);
  });

  it('shows nothing of an account the caller is not in, scope and design included', () => {
    expect(KINDS.filter((kind) => canSeeDecision(SCOPE, { accountId: FOREIGN, kind }))).toEqual([]);
    const nobody: DecisionViewerScope = { ownedAccountIds: [], memberAccountIds: [] };
    expect(canSeeDecision(nobody, { accountId: OWN, kind: 'scope' })).toBe(false);
  });

  it('reads member visibility for a known kind only', () => {
    expect(isMemberVisibleKind('design')).toBe(true);
    expect(isMemberVisibleKind('money')).toBe(false);
    expect(isMemberVisibleKind(null)).toBe(false);
  });
});

describe('visibilitySqlOf', () => {
  it('binds the owned and the member accounts as two JSON lists, the member term account-bound', () => {
    expect(visibilitySqlOf({ ownedAccountIds: ['acc-1', 'acc-2'], memberAccountIds: ['acc-3'] }, 3)).toEqual({
      sql:
        '(d.account_id IN (SELECT value FROM json_each(?3))' +
        " OR (d.account_id IN (SELECT value FROM json_each(?4)) AND d.kind IN ('scope', 'design')))",
      binds: ['["acc-1","acc-2"]', '["acc-3"]'],
    });
  });

  it('counts an account in both lists as owned, and binds empty lists for a caller in no account', () => {
    expect(visibilitySqlOf({ ownedAccountIds: ['a', 'a'], memberAccountIds: ['a', 'b'] }, 1, 'log').binds).toEqual([
      '["a"]',
      '["b"]',
    ]);
    const empty = visibilitySqlOf({ ownedAccountIds: [], memberAccountIds: [] }, 1, 'log');
    expect(empty.sql).toContain('log.account_id IN (SELECT value FROM json_each(?1))');
    expect(empty.binds).toEqual(['[]', '[]']);
  });
});

describe('kindOf', () => {
  it('is the strictest category: anything but scope wins', () => {
    expect(kindOf(['scope', 'money'])).toBe('money');
    expect(kindOf(['scope'])).toBe('scope');
    expect(kindOf([])).toBeNull();
  });
});
