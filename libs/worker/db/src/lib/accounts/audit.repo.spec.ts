import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID } from '@shared/contracts';
import {
  AuditDetailsTooLargeError,
  AuditRepo,
  auditDetailsJson,
  auditEventStatement,
  auditedWrite,
  auditedWriteAll,
  type NewAuditEvent,
} from './audit.repo';
import * as auditModule from './audit.repo';

const ACCOUNT = '01M6YSNJ00000000000000AD01';
const T0 = '2026-11-09T10:00:00.000Z';

const event = (overrides: Partial<NewAuditEvent> = {}): NewAuditEvent => ({
  accountId: ACCOUNT,
  at: T0,
  actorKind: 'user',
  actor: '01M6YSNJ00000000000000VSR1',
  kind: 'auth.signed-in',
  target: null,
  ...overrides,
});

beforeAll(async () => {
  await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, 'audit-acct', 'A', ?2)`)
    .bind(ACCOUNT, T0)
    .run();
});

/** The source with its comments blanked, string and template literals kept: the SQL lives in those. */
function withoutComments(source: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i);
    if (quote !== null) {
      out += char;
      if (char === '\\') {
        out += source.charAt(i + 1);
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
    } else if (char === '/' && source.charAt(i + 1) === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end - 1;
    } else if (char === '/' && source.charAt(i + 1) === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 1;
      out += ' ';
    } else {
      if (char === "'" || char === '"' || char === '`') {
        quote = char;
      }
      out += char;
    }
  }
  return out;
}

/** A call of SQLite's `changes()` in code, whatever its case or spacing; `total_changes()` and `meta.changes` are not. */
const callsChanges = (source: string): boolean => /(?<![\w.])changes\s*\(/i.test(withoutComments(source));

describe('AuditRepo', () => {
  const repo = new AuditRepo(env.DB);

  it('appends a row and reads it back', async () => {
    await repo.append(
      event({ kind: 'invite.created', target: 'invite', details: { role: 'member' }, ipCountry: 'UA' }),
    );

    const page = await repo.listForAccount(ACCOUNT, null, 10);

    expect(page.nextCursor).toBeNull();
    expect(page.events).toEqual([
      expect.objectContaining({
        accountId: ACCOUNT,
        actorKind: 'user',
        kind: 'invite.created',
        target: 'invite',
        details: { role: 'member' },
        ipCountry: 'UA',
      }),
    ]);
  });

  it('pages newest first with a cursor and never shows another account', async () => {
    await env.DB.batch([1, 2, 3, 4, 5].map((n) => auditEventStatement(env.DB, event({ target: `n${n}` }))));
    await repo.append(event({ accountId: OWNER_ACCOUNT_ID, target: 'other-account' }));

    const first = await repo.listForAccount(ACCOUNT, null, 2);
    expect(first.events.map((row) => row.target)).toEqual(['n5', 'n4']);
    expect(first.nextCursor).toBe(first.events[1]?.id);

    const second = await repo.listForAccount(ACCOUNT, first.nextCursor, 2);
    expect(second.events.map((row) => row.target)).toEqual(['n3', 'n2']);

    const rest = await repo.listForAccount(ACCOUNT, second.nextCursor, 100);
    // `invite` is the row of the test before.
    expect(rest.events.map((row) => row.target)).toEqual(['n1', 'invite']);
    expect(rest.nextCursor).toBeNull();
    expect(rest.events.every((row) => row.accountId === ACCOUNT)).toBe(true);
  });

  it('clamps the page size to 1–100', async () => {
    const page = await repo.listForAccount(ACCOUNT, null, 0);
    expect(page.events).toHaveLength(1);
  });

  it('redacts credentials in details before they reach D1', async () => {
    const token = `ghs_${'a'.repeat(36)}`;
    await repo.append(
      event({ target: 'redacted', details: { note: `token ${token}`, authorization: 'Bearer x' } }),
    );

    const stored = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE target = 'redacted'`,
    ).first<string>('details');

    expect(stored).not.toContain(token);
    expect(stored).not.toContain('Bearer x');
    // The shared pattern list names the kind; `redact`'s own formats would have masked it as `[redacted]`.
    expect(JSON.parse(stored ?? '{}')).toEqual({
      note: 'token [redacted:github-token]',
      authorization: '[redacted]',
    });
  });

  // Security review of #473: invite tokens, session ids and enrolment codes are bare random strings no value pattern
  // recognises, so their keys decide.
  it('redacts values under credential-like keys, at any depth, whatever they look like', () => {
    const bare = 'q3Vb9_x-Lm2Pz7Rt0Yw4Kc8Hd1Fs6Gj5Nu3Ea9Bo2Ix'; // 43 base64url characters, no prefix
    expect(bare).toHaveLength(43);

    const stored = JSON.parse(
      auditDetailsJson({
        inviteToken: bare,
        session: bare,
        enrolmentCode: bare,
        nested: { clientSecret: bare, apiKey: bare, list: [{ password: bare }] },
        role: 'member',
        keyId: 'k-1',
      }),
    ) as unknown;

    expect(JSON.stringify(stored)).not.toContain(bare);
    expect(stored).toEqual({
      inviteToken: '[redacted]',
      session: '[redacted]',
      enrolmentCode: '[redacted]',
      nested: { clientSecret: '[redacted]', apiKey: '[redacted]', list: [{ password: '[redacted]' }] },
      role: 'member',
      keyId: 'k-1',
    });
  });

  // #474 security re-check: free text in `details` goes through `@shared/redaction` first, so a job token, an
  // Anthropic key or a PEM in a value is masked whatever key it sits under.
  it('masks every secret shape of @shared/redaction in string values, at any depth', async () => {
    const jobToken = `tcj_${'b'.repeat(43)}`;
    const anthropic = `sk-ant-${'c'.repeat(40)}`;
    const pat = `github_pat_${'d'.repeat(30)}`;
    await repo.append(
      event({
        target: 'shapes',
        details: { reason: `use ${jobToken} now`, nested: { list: [anthropic] }, label: pat },
      }),
    );

    const stored = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE target = 'shapes'`,
    ).first<string>('details');

    for (const secret of [jobToken, anthropic, pat]) {
      expect(stored).not.toContain(secret);
    }
    expect(JSON.parse(stored ?? '{}')).toEqual({
      reason: 'use [redacted:job-token] now',
      nested: { list: ['[redacted:anthropic-key]'] },
      label: '[redacted:github-token]',
    });
  });

  // #467: one sentinel per format of the shared list, whole and cut off (the loose mode of the logger's `redact`
  // runs after the strict pass), so an append-only row never carries one.
  it.each([
    ['a console job token', 'job-token', `tcj_${'k'.repeat(43)}`],
    ['a job token cut off', 'job-token', `tcj_${'k'.repeat(9)}`],
    ['TC_JOB_TOKEN as an assignment', 'job-token', `TC_JOB_TOKEN=${'v'.repeat(20)}`],
    ['a runner enrolment code', 'enrolment-code', `tce_${'e'.repeat(43)}`],
    ['a GitHub installation token', 'github-token', `ghs_${'A1b2'.repeat(9)}`],
    ['a GitLab token', 'gitlab-token', `glpat-${'aB3_-'.repeat(4)}`],
    // Assembled at run time, so the repository's secret scan never sees a token-shaped literal.
    ['a JWT', 'jwt', ['eyJhbGciOiJSUzI1NiJ9', 'eyJzdWIiOiJqb2ItMSJ9', 'c2ln'].join('.')],
    ['an npm token', 'npm-token', `npm_${'Qw3e'.repeat(9)}`],
    ['an AWS access key id', 'aws-access-key', `AKIA${'Z7Q2'.repeat(4)}`],
    [
      'a PEM private key',
      'private-key',
      ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQ\n-----END ', 'PRIVATE KEY-----'].join(''),
    ],
  ])('masks %s in details before the row is written', async (_, kind, secret) => {
    const target = `format-${kind}-${String(secret.length)}`;
    await repo.append(event({ target, details: { note: `saw ${secret} here`, list: [secret] } }));

    const stored = await env.DB.prepare(`SELECT details FROM audit_events WHERE target = ?1`)
      .bind(target)
      .first<string>('details');

    expect(stored).not.toContain(secret.slice(-8));
    expect(stored).toContain(`[redacted:${kind}]`);
  });

  it('refuses details over the bound instead of cutting them', () => {
    expect(() => auditDetailsJson({ text: 'x'.repeat(5000) })).toThrow(AuditDetailsTooLargeError);
  });

  it('counts the bound in UTF-8 bytes, as the column does', () => {
    // About 2,100 characters, about 4,200 bytes.
    expect(() => auditDetailsJson({ text: 'é'.repeat(2100) })).toThrow(AuditDetailsTooLargeError);
    expect(() => auditDetailsJson({ text: 'é'.repeat(2000) })).not.toThrow();
  });

  it('drops an ip country that is not two capital letters', async () => {
    await repo.append(event({ target: 'country', ipCountry: 'ua; DROP' }));
    expect(
      await env.DB.prepare(`SELECT ip_country FROM audit_events WHERE target = 'country'`).first(
        'ip_country',
      ),
    ).toBeNull();
  });

  it('fails the whole batch with its action when the audit row is refused', async () => {
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM accounts').first<number>('n');
    await expect(
      env.DB.batch([
        env.DB.prepare(
          `INSERT INTO accounts (id, slug, name, created_at) VALUES ('01M6YSNJ00000000000000AD02', 'audit-b', 'B', ?1)`,
        ).bind(T0),
        // A user event outside an account: the CHECK refuses it, so the account above is not written either.
        auditEventStatement(env.DB, event({ accountId: null })),
      ]),
    ).rejects.toThrow(/CHECK/);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM accounts').first<number>('n')).toBe(before);
  });

  // #522: the guarded write and its audit row come as one pair, so nothing can sit between them in a batch.
  describe('auditedWrite', () => {
    const rename = (from: string, to: string): D1PreparedStatement =>
      env.DB.prepare(`UPDATE accounts SET name = ?3 WHERE id = ?1 AND name = ?2`).bind(ACCOUNT, from, to);
    const auditedRows = async (target: string): Promise<number | null> =>
      env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE target = ?1`)
        .bind(target)
        .first<number>('n');

    it('writes the audit row when its write changed a row', async () => {
      const [write] = await env.DB.batch([
        ...auditedWrite(env.DB, rename('A', 'A2'), event({ kind: 'team.paused', target: 'aw-changed' })),
      ]);
      expect(write?.meta.changes).toBe(1);
      expect(await auditedRows('aw-changed')).toBe(1);
      await rename('A2', 'A').run();
    });

    it('writes no audit row when its write changed nothing', async () => {
      const [write] = await env.DB.batch([
        ...auditedWrite(
          env.DB,
          rename('no such name', 'X'),
          event({ kind: 'team.paused', target: 'aw-unchanged' }),
        ),
      ]);
      expect(write?.meta.changes).toBe(0);
      expect(await auditedRows('aw-unchanged')).toBe(0);
    });

    it('judges its own write, not a statement earlier in the batch', async () => {
      await env.DB.batch([
        rename('A', 'A3'),
        ...auditedWrite(
          env.DB,
          rename('no such name', 'X'),
          event({ kind: 'team.paused', target: 'aw-earlier' }),
        ),
      ]);
      expect(await auditedRows('aw-earlier')).toBe(0);
      await rename('A3', 'A').run();
    });

    it('writes every row of auditedWriteAll when its write changed a row, and none when it changed nothing', async () => {
      await env.DB.batch([
        ...auditedWriteAll(env.DB, rename('A', 'A4'), [
          event({ kind: 'team.paused', target: 'awa-changed' }),
          event({ kind: 'team.resumed', target: 'awa-changed' }),
        ]),
      ]);
      expect(await auditedRows('awa-changed')).toBe(2);
      await rename('A4', 'A').run();
      await env.DB.batch([
        ...auditedWriteAll(env.DB, rename('no such name', 'X'), [
          event({ kind: 'team.paused', target: 'awa-unchanged' }),
          event({ kind: 'team.resumed', target: 'awa-unchanged' }),
        ]),
      ]);
      expect(await auditedRows('awa-unchanged')).toBe(0);
    });

    // #531: judged on the module's runtime exports, not its source text.
    it('keeps the changes() condition out of the module exports', () => {
      const exported = Object.keys(auditModule);
      expect(exported).toContain('auditedWrite');
      expect(exported).not.toContain('WROTE_PREVIOUS_STATEMENT');
      expect(Object.values(auditModule)).not.toContainEqual({
        exists: 'SELECT 1 WHERE changes() > 0',
        params: [],
      });
    });

    it('is the only module that calls changes()', () => {
      const offenders = Object.entries(env.TEST_LIBRARY_SOURCES)
        .filter(([path, text]) => path !== 'lib/accounts/audit.repo.ts' && callsChanges(text))
        .map(([path]) => path);
      expect(offenders).toEqual([]);
      expect(callsChanges(env.TEST_LIBRARY_SOURCES['lib/accounts/audit.repo.ts'] ?? '')).toBe(true);
    });

    it('catches changes() written with spacing or in another case', () => {
      expect(callsChanges('`SELECT 1 WHERE changes () > 0`')).toBe(true);
      expect(callsChanges('`SELECT 1 WHERE CHANGES(\n) > 0`')).toBe(true);
    });

    it('is not tripped by a comment that mentions changes()', () => {
      expect(callsChanges('// changes() reads the previous statement\nconst x = 1;')).toBe(false);
      expect(callsChanges('/** see changes() in audit.repo */ const y = meta.changes;')).toBe(false);
      expect(callsChanges('`SELECT total_changes()`')).toBe(false);
    });
  });

  it('offers no way to change or remove a row', () => {
    const methods = Object.getOwnPropertyNames(AuditRepo.prototype).filter((name) => name !== 'constructor');
    expect(methods.sort()).toEqual(['append', 'latestOfKind', 'listForAccount']);
  });
});

describe('@worker/db sources', () => {
  const sources = Object.entries(env.TEST_LIBRARY_SOURCES);

  it('are scanned (the check is not vacuous)', () => {
    expect(sources.map(([path]) => path)).toEqual(
      expect.arrayContaining(['index.ts', 'lib/accounts/audit.repo.ts']),
    );
  });

  it('hold no UPDATE, DELETE or REPLACE of audit_events', () => {
    const writes =
      /\b(?:UPDATE\s+audit_events|DELETE\s+FROM\s+audit_events|REPLACE\s+INTO\s+audit_events|INSERT\s+OR\s+REPLACE\s+INTO\s+audit_events)\b/i;
    const offenders = sources.filter(([, text]) => writes.test(text)).map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  // #472/#473 security re-review: `UPDATE OR REPLACE` (and any other `UPDATE OR …` conflict clause) on a tenancy
  // table resolves a UNIQUE collision by deleting the other row without its DELETE triggers — another account's
  // empty project, or an installation link, could vanish through the slug or repository index. The 0018 triggers
  // guard INSERT; this guards the statements.
  it.each(['accounts', 'users', 'projects', 'installations', 'account_members', 'sessions'])(
    'hold no UPDATE OR … / REPLACE INTO of %s',
    (table) => {
      const conflicting = new RegExp(
        String.raw`\b(?:UPDATE\s+OR\s+\w+\s+${table}|REPLACE\s+INTO\s+${table}|INSERT\s+OR\s+REPLACE\s+INTO\s+${table})\b`,
        'i',
      );
      const offenders = sources.filter(([, text]) => conflicting.test(text)).map(([path]) => path);
      expect(offenders).toEqual([]);
    },
  );

  it('would catch an UPDATE OR REPLACE (the scan is not vacuous)', () => {
    const conflicting = /\bUPDATE\s+OR\s+\w+\s+projects\b/i;
    expect(conflicting.test('UPDATE OR REPLACE projects SET slug = ?1')).toBe(true);
    expect(conflicting.test('UPDATE OR IGNORE projects SET slug = ?1')).toBe(true);
    expect(conflicting.test('UPDATE projects SET slug = ?1')).toBe(false);
  });
});
