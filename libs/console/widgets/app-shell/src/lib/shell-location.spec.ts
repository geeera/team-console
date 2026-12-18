import { documentTitleOf, pageTitleSourceOf } from './shell-location';

describe('pageTitleSourceOf (#1517)', () => {
  it('names a cross-project screen by its area', () => {
    expect(pageTitleSourceOf('/decisions?q=r2')).toEqual({ key: 'shell.decisions', slug: null });
    expect(pageTitleSourceOf('/settings/runners')).toEqual({ key: 'shell.settings', slug: null });
    expect(pageTitleSourceOf('/admin/environment/dev')).toEqual({ key: 'shell.settings', slug: null });
  });

  it('names a project tab, the team run and Find, each with its project', () => {
    expect(pageTitleSourceOf('/p/team-console/board?tab=pr')).toEqual({
      key: 'space.board',
      slug: 'team-console',
    });
    expect(pageTitleSourceOf('/p/team-console/run?run=01J')).toEqual({
      key: 'teamGraph.title',
      slug: 'team-console',
    });
    expect(pageTitleSourceOf('/p/team-console/find')).toEqual({ key: 'find.title', slug: 'team-console' });
  });

  it('leaves the name to the project on a task, a pull request and any other path', () => {
    expect(pageTitleSourceOf('/p/team-console/t/12')).toEqual({ key: null, slug: 'team-console' });
    expect(pageTitleSourceOf('/p/team-console/prs/4')).toEqual({ key: null, slug: 'team-console' });
    expect(pageTitleSourceOf('/p/team-console/constructor')).toEqual({ key: null, slug: 'team-console' });
    expect(pageTitleSourceOf('/nowhere')).toEqual({ key: null, slug: null });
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
