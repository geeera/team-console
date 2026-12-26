import { documentTitleOf, pageTitleSourceOf } from './shell-location';

describe('pageTitleSourceOf (#1517)', () => {
  it('names a cross-project screen by its area', () => {
    expect(pageTitleSourceOf('/decisions?q=r2')).toEqual({ key: 'shell.decisions', slug: null, n: null });
    expect(pageTitleSourceOf('/stop')).toEqual({ key: 'shell.stop', slug: null, n: null });
    expect(pageTitleSourceOf('/settings/runners')).toEqual({ key: 'shell.settings', slug: null, n: null });
    expect(pageTitleSourceOf('/admin/environment/dev')).toEqual({
      key: 'shell.settings',
      slug: null,
      n: null,
    });
  });

  it('names a project tab, the team run and Find, each with its project', () => {
    expect(pageTitleSourceOf('/p/team-console/board?tab=pr')).toEqual({
      key: 'space.board',
      slug: 'team-console',
      n: null,
    });
    expect(pageTitleSourceOf('/p/team-console/run?run=01J')).toEqual({
      key: 'teamGraph.title',
      slug: 'team-console',
      n: null,
    });
    expect(pageTitleSourceOf('/p/team-console/find')).toEqual({
      key: 'find.title',
      slug: 'team-console',
      n: null,
    });
  });

  it('names a task or a pull request by the number in the route, never its own title text (#1548)', () => {
    expect(pageTitleSourceOf('/p/team-console/t/12')).toEqual({
      key: 'item.windowTitle',
      slug: 'team-console',
      n: 12,
    });
    expect(pageTitleSourceOf('/p/team-console/prs/4')).toEqual({
      key: 'gate.pr.windowTitle',
      slug: 'team-console',
      n: 4,
    });
  });

  it('leaves the name to the project on a malformed number and any other path', () => {
    expect(pageTitleSourceOf('/p/team-console/t/not-a-number')).toEqual({
      key: null,
      slug: 'team-console',
      n: null,
    });
    expect(pageTitleSourceOf('/p/team-console/prs/')).toEqual({ key: null, slug: 'team-console', n: null });
    expect(pageTitleSourceOf('/p/team-console/constructor')).toEqual({
      key: null,
      slug: 'team-console',
      n: null,
    });
    expect(pageTitleSourceOf('/nowhere')).toEqual({ key: null, slug: null, n: null });
  });
});

describe('documentTitleOf (#1517)', () => {
  it('puts the screen, then its project, then the app', () => {
    expect(documentTitleOf('Team Console Dev', 'Доска', 'Team Console')).toBe(
      'Доска · Team Console — Team Console Dev',
    );
    expect(documentTitleOf('Team Console', 'Решения', null)).toBe('Решения — Team Console');
    expect(documentTitleOf('Team Console', null, 'Sheltrix')).toBe('Sheltrix — Team Console');
  });

  it('is the app name alone when nothing names the screen', () => {
    expect(documentTitleOf('Team Console', null, null)).toBe('Team Console');
    expect(documentTitleOf('Team Console', '', null)).toBe('Team Console');
  });
});
