import { shownFilterValueOf } from './filter-chip';

const ALL = { value: '', label: 'Все проекты', short: 'Все' };
const PROJECTS = [ALL, { value: 'team-console', label: 'Team Console' }, { value: 'acme', label: 'Acme' }];

describe('shownFilterValueOf (#1439)', () => {
  it('shows a listed project as itself', () => {
    expect(shownFilterValueOf('acme', PROJECTS)).toBe('acme');
  });

  it('shows «all» for a project the list does not hold (an unknown or archived ?project=)', () => {
    expect(shownFilterValueOf('gone', PROJECTS)).toBe('');
  });

  it('shows «all» with no filter', () => {
    expect(shownFilterValueOf(null, PROJECTS)).toBe('');
    expect(shownFilterValueOf('', PROJECTS)).toBe('');
  });

  it('keeps the value while the list is not read yet, so a known project never flashes «all»', () => {
    expect(shownFilterValueOf('acme', [ALL])).toBe('acme');
  });
});
