import { pushTargetOf, questionNumberOf } from './push-target';

describe('pushTargetOf', () => {
  it('accepts the targets the Worker builds', () => {
    expect(pushTargetOf('/needs-you')).toEqual({ kind: 'needs-you' });
    expect(pushTargetOf('/notices')).toEqual({ kind: 'notices' });
    expect(pushTargetOf('/p/storify/questions#42')).toEqual({
      kind: 'question',
      slug: 'storify',
      number: 42,
    });
    expect(pushTargetOf('/p/team-console/questions#7')).toEqual({
      kind: 'question',
      slug: 'team-console',
      number: 7,
    });
    expect(pushTargetOf('/p/storify/chat')).toEqual({ kind: 'chat', slug: 'storify' });
  });

  it('accepts exactly the push button’s form of a question (#1323)', () => {
    expect(pushTargetOf('/p/storify/questions/recommended#42')).toEqual({
      kind: 'question-recommended',
      slug: 'storify',
      number: 42,
    });
  });

  it.each([
    ['no fragment', '/p/storify/questions/recommended'],
    ['an empty fragment', '/p/storify/questions/recommended#'],
    ['a fragment that is not digits', '/p/storify/questions/recommended#4a'],
    ['zero', '/p/storify/questions/recommended#0'],
    ['a query', '/p/storify/questions/recommended?x=1#1'],
    ['a query that writes', '/p/storify/questions/recommended?confirm=1#1'],
    ['a trailing slash', '/p/storify/questions/recommended/#1'],
    ['a second segment', '/p/storify/questions/recommended/confirm#1'],
    ['a segment before it', '/p/storify/questions/x/recommended#1'],
    ['a look-alike segment', '/p/storify/questions/recommend#1'],
    ['a longer look-alike', '/p/storify/questions/recommended-now#1'],
    ['another case', '/p/storify/questions/Recommended#1'],
    ['an encoded segment', '/p/storify/questions/recommend%65d#1'],
    ['matrix parameters', '/p/storify/questions/recommended;confirm=1#1'],
    ['dot segments', '/p/storify/questions/recommended/..#1'],
    ['another section', '/p/storify/board/recommended#1'],
    ['an invalid slug', '/p/Storify/questions/recommended#1'],
    ['an encoded slug', '/p/st%6Frify/questions/recommended#1'],
    ['a protocol-relative URL', '//evil.example/p/storify/questions/recommended#1'],
    ['another origin', 'https://evil.example/p/storify/questions/recommended#1'],
    ['a scheme', 'javascript:alert(1)//p/storify/questions/recommended#1'],
    ['a javascript url', 'javascript:/p/storify/questions/recommended#1'],
    ['a backslash trick', '/\\evil.example/p/storify/questions/recommended#1'],
  ])('ignores the button’s form with %s', (_, url) => {
    expect(pushTargetOf(url)).toBeNull();
  });

  it.each([
    ['another origin', 'https://evil.example/needs-you'],
    ['a protocol-relative URL', '//evil.example/p/storify/questions#1'],
    ['a backslash trick', '/\\evil.example/needs-you'],
    ['a scheme', 'javascript:alert(1)'],
    ['a relative path', 'p/storify/questions#1'],
    ['a query', '/needs-you?x=1'],
    ['a fragment on Needs you', '/needs-you#1'],
    ['a fragment on the notices', '/notices#01M6YSNJ000000000000000001'],
    ['a query on the notices', '/notices?id=1'],
    ['one notice by path', '/notices/01M6YSNJ000000000000000001'],
    ['a trailing slash on the notices', '/notices/'],
    ['the notices on another origin', 'https://evil.example/notices'],
    ['an encoded notices path', '/notic%65s'],
    ['a look-alike path', '/notices-settings'],
    ['no fragment', '/p/storify/questions'],
    ['a fragment that is not digits', '/p/storify/questions#42abc'],
    ['an element id as fragment', '/p/storify/questions#tc-main'],
    ['a negative number', '/p/storify/questions#-1'],
    ['zero', '/p/storify/questions#0'],
    ['an empty fragment', '/p/storify/questions#'],
    ['an invalid slug', '/p/Storify/questions#1'],
    ['an encoded slug', '/p/st%6Frify/questions#1'],
    ['dot segments', '/p/storify/../settings/questions#1'],
    ['another section', '/p/storify/board#1'],
    ['a fragment on the chat', '/p/storify/chat#1'],
    ['a query on the chat', '/p/storify/chat?after=1'],
    ['a trailing slash on the chat', '/p/storify/chat/'],
    ['a deeper chat path', '/p/storify/chat/01M6YSNJ000000000000000001'],
    ['an invalid slug on the chat', '/p/Storify/chat'],
    ['an encoded chat path', '/p/storify/ch%61t'],
    ['a deeper path', '/p/storify/questions/1#1'],
    ['not a string', 42],
    ['nothing', undefined],
  ])('ignores %s', (_, url) => {
    expect(pushTargetOf(url)).toBeNull();
  });
});

describe('questionNumberOf', () => {
  it('takes digits only', () => {
    expect(questionNumberOf('72')).toBe(72);
    expect(questionNumberOf(' 72')).toBeNull();
    expect(questionNumberOf('7e2')).toBeNull();
    expect(questionNumberOf('0x10')).toBeNull();
    expect(questionNumberOf('')).toBeNull();
    expect(questionNumberOf(null)).toBeNull();
    expect(questionNumberOf('9999999999999999')).toBeNull();
  });
});
