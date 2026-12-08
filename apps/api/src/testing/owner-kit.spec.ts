import { env } from 'cloudflare:test';
import { undecryptableSql } from './owner-kit';

async function tampered(value: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `WITH t(access_token_enc) AS (SELECT ?1) SELECT ${undecryptableSql('access_token_enc')} AS value FROM t`,
  )
    .bind(value)
    .first<{ value: string }>();
  return row?.value ?? null;
}

describe('undecryptableSql (#959)', () => {
  it.each([
    ['an IV that already starts with ff', 'ff12ab', '0f12ab'],
    ['an IV that starts with f0', 'f012ab', '0012ab'],
    ['any other IV', '3c12ab', 'fc12ab'],
  ])('always changes the first hex digit: %s', async (_label, value, expected) => {
    expect(await tampered(value)).toBe(expected);
  });
});
