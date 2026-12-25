import { linkRecorderOf, linkRecordersOf } from './link-recorders';

describe('LINK_RECORDERS (#1556 T10)', () => {
  it('names the recorder of a configured repository by its numeric id', () => {
    const recorders = linkRecordersOf('{"1395026456": "team-console-team[bot]", "42": "acme-team[bot]"}');
    expect(linkRecorderOf(recorders, 1395026456)).toEqual({ kind: 'known', login: 'team-console-team[bot]' });
    expect(linkRecorderOf(recorders, 42)).toEqual({ kind: 'known', login: 'acme-team[bot]' });
  });

  it('knows no recorder for a repository it does not list', () => {
    expect(linkRecorderOf(linkRecordersOf('{"42": "acme-team[bot]"}'), 43)).toMatchObject({ kind: 'none' });
  });

  it.each([undefined, '', '   '])('knows no recorder when the var is absent (%j)', (raw) => {
    expect(linkRecordersOf(raw)).toEqual({ kind: 'absent' });
    expect(linkRecorderOf(linkRecordersOf(raw), 42)).toMatchObject({ kind: 'none' });
  });

  it.each([
    'not json',
    '[]',
    'null',
    '"acme-team[bot]"',
    '{"acme/repo": "acme-team[bot]"}',
    '{"042": "acme-team[bot]"}',
    '{"42": "geeera"}',
    '{"42": "Acme-Team[bot]"}',
    '{"42": 7}',
    '{"42": "acme-team[bot]", "43": "x y[bot]"}',
  ])('takes %j for malformed as a whole, trusting no entry of it', (raw) => {
    const recorders = linkRecordersOf(raw);
    expect(recorders).toEqual({ kind: 'malformed' });
    expect(linkRecorderOf(recorders, 42)).toMatchObject({ kind: 'none' });
  });
});
