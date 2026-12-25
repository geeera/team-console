import { branchNamesItem, isAutomationBranch } from './pr-branch';

// #1567: a job links a pull request only to the item its head branch names, in the plugin's branch form.
describe('branchNamesItem', () => {
  it.each([
    ['feature/tc-412-export-csv'],
    ['fix/TC-412-login'],
    ['Feature/tc-412'],
    ['chore/tc-412_cleanup'],
    ['hotfix/tc-412.1'],
    ['feature/tc-412/part'],
    ['fix/412-login'],
    ['feature/412'],
    ['fix/#412-login'],
  ])('takes %s for TC-412', (headRef) => {
    expect(branchNamesItem(headRef, 'TC', 412)).toBe(true);
  });

  it.each([
    ['another item', 'feature/tc-41-export'],
    ['a longer number', 'feature/tc-4120-export'],
    ['a leading zero', 'feature/tc-0412-export'],
    ['another project’s key', 'feature/st-412-export'],
    ['no type segment', 'tc-412-export'],
    ['a type segment with digits', 'v2/tc-412-export'],
    ['the item after the slug', 'feature/export-tc-412'],
    ['the number glued to a word', 'feature/412abc'],
    ['an automation branch', 'chore/product-team-412'],
    ['an empty name', ''],
  ])('refuses %s', (_, headRef) => {
    expect(branchNamesItem(headRef, 'TC', 412)).toBe(false);
  });
});

describe('isAutomationBranch', () => {
  it('is the self-update branch form, in any case', () => {
    expect(isAutomationBranch('chore/product-team-0.13.0')).toBe(true);
    expect(isAutomationBranch('Chore/Product-Team-0.13.0')).toBe(true);
    expect(isAutomationBranch('chore/tc-412-product-team')).toBe(false);
  });
});
