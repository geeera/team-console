/// <reference types='vitest' />
import { webcrypto } from 'node:crypto';
import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// A GitHub App key generated for this run only: no test may read a real GitHub credential (ADR 0003, #9).
async function generateTestAppKey(): Promise<{ pem: string; publicJwk: string }> {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const body = der.match(/.{1,64}/g)?.join('\n') ?? '';
  return {
    pem: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    publicJwk: JSON.stringify(await webcrypto.subtle.exportKey('jwk', publicKey)),
  };
}

// Integration tests through `SELF.fetch` inside workerd, with the real wrangler.jsonc (env `dev`), an isolated
// in-memory D1 migrated in src/test-setup.ts, and the assets router from the config.
// Owner-connection secrets for this run only (#59): a random master key and a client secret the sentinel test
// looks for; neither is, nor looks like, a real credential.
function generateOwnerFlowSecrets(): { encryptionKey: string; clientSecret: string } {
  return {
    encryptionKey: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    clientSecret: `TESTSECRET${Buffer.from(webcrypto.getRandomValues(new Uint8Array(12))).toString('hex')}`,
  };
}

// A VAPID pair for this run only (#11): the private half is the sentinel the push specs look for in every response
// and log line.
async function generateTestVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const { privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const jwk = await webcrypto.subtle.exportKey('jwk', privateKey);
  const point = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]);
  return { publicKey: point.toString('base64url'), privateKey: jwk.d ?? '' };
}

// The test shell plus the console's real `_headers` (#118) and icons (#237), so the specs assert the policy that ships, applied by
// the same assets layer, instead of a copy that could drift.
async function prepareTestAssets(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'tc-api-test-assets-'));
  await cp(resolve(import.meta.dirname, 'test-assets'), directory, { recursive: true });
  await cp(resolve(import.meta.dirname, '../console/public/_headers'), join(directory, '_headers'));
  // The real per-environment icon sets (#237): routes/app-identity.ts answers /brand/* from them.
  await cp(resolve(import.meta.dirname, '../console/public/icons'), join(directory, 'icons'), {
    recursive: true,
  });
  return directory;
}

export default defineConfig(async () => {
  const appKey = await generateTestAppKey();
  const ownerFlow = generateOwnerFlowSecrets();
  const vapid = await generateTestVapidKeys();
  return {
    resolve: {
      tsconfigPaths: true,
    },
    root: import.meta.dirname,
    cacheDir: '../../node_modules/.vite/apps/api',
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc', environment: 'dev' },
        miniflare: {
          // The Angular build is not a prerequisite of the Worker's tests: a one-page fixture stands in for
          // dist/apps/console/browser. Binding, SPA fallback and run_worker_first still come from wrangler.jsonc.
          assets: { directory: await prepareTestAssets() },
          // Empty D1s that migrations.spec.ts migrates step by step (#434: the 0014 rebuild of
          // idempotency_keys keeps the rows of the previous deploy); one per step test, since a step cannot be undone
          // (#452: the 0016 approval backfill; #465: the 0018 owner backfill, connected, unconnected and ambiguous; #462: the 0019 rebuild).
          d1Databases: {
            MIGRATION_DB: 'migration-steps',
            MIGRATION_DB_0016: 'migration-steps-0016',
            MIGRATION_DB_0018: 'migration-steps-0018',
            MIGRATION_DB_0018_NO_OWNER: 'migration-steps-0018-no-owner',
            MIGRATION_DB_0018_AMBIGUOUS: 'migration-steps-0018-ambiguous',
            MIGRATION_DB_0019: 'migration-steps-0019',
            // #529: 0025's pr-link index over a database that already holds a duplicate link.
            MIGRATION_DB_0025: 'migration-steps-0025',
            // #545: 0026's sprint title index over a database that already holds titles repeated in another case.
            MIGRATION_DB_0026: 'migration-steps-0026',
            // #554: 0027's re-key of title_key over rows 0026 left untrimmed.
            MIGRATION_DB_0027: 'migration-steps-0027',
            // #571: 0028's runner pause columns over a runner enrolled before them.
            MIGRATION_DB_0028: 'migration-steps-0028',
            // #456: 0029's rank backfill and item_events rebuild over existing items and events.
            MIGRATION_DB_0029: 'migration-steps-0029',
            // #578: 0030's rename guard over rows 0026 keyed and left unkeyed.
            MIGRATION_DB_0030: 'migration-steps-0030',
            // #668: 0031's dispatch columns over a project and a job that exist before them.
            MIGRATION_DB_0031: 'migration-steps-0031',
            // #1039: 0045's rebuild of jobs over live and finished jobs, their events and a parent/child chain.
            MIGRATION_DB_0045: 'migration-steps-0045',
            // #799: 0048's creator/enroller backfill over projects and runners from before 0036.
            MIGRATION_DB_0048: 'migration-steps-0048',
            // #793: 0050's per-user push devices over rows from before it, with and without the 0018 owner user.
            MIGRATION_DB_0050: 'migration-steps-0050',
            MIGRATION_DB_0073: 'migration-steps-0073',
            MIGRATION_DB_0076: 'migration-steps-0076',
            MIGRATION_DB_0084: 'migration-steps-0084',
            MIGRATION_DB_0079: 'migration-steps-0079',
            MIGRATION_DB_0083: 'migration-steps-0083',
            // The step test of 0080 (#1567): verdict rows from before a verdict named its base.
            MIGRATION_DB_0080: 'migration-steps-0080',
            MIGRATION_DB_0050_NO_OWNER: 'migration-steps-0050-no-owner',
            // #1559: rows written before 0078 rebuilds the notices and the schedules.
            MIGRATION_DB_0078: 'migration-steps-0078',
          },
          // #1555: the attachments bucket, in memory, instead of the one wrangler.jsonc names for dev.
          r2Buckets: { FILES: 'attachments-test' },
          bindings: {
            TEST_MIGRATIONS: await readD1Migrations(resolve(import.meta.dirname, 'migrations')),
            // The auth placeholder fails closed; route specs run with the local bypass the way `nx serve api`
            // and the Dockerfile do. auth.middleware.spec.ts overrides these per case.
            ENVIRONMENT: 'local',
            AUTH_MODE: 'local',
            // Off in every environment (#1559); the specs of the stop need it on, and those of the switch set it themselves.
            ACCOUNT_STOP_OFFERED: 'true',
            GITHUB_APP_ID: '123456',
            GITHUB_APP_PRIVATE_KEY: appKey.pem,
            TEST_GITHUB_APP_PUBLIC_JWK: appKey.publicJwk,
            GITHUB_APP_CLIENT_ID: 'Iv23liTESTCLIENT',
            GITHUB_APP_CLIENT_SECRET: ownerFlow.clientSecret,
            TOKEN_ENCRYPTION_KEY: ownerFlow.encryptionKey,
            OWNER_GITHUB_LOGIN: 'geeera',
            VAPID_PUBLIC_KEY: vapid.publicKey,
            VAPID_PRIVATE_KEY: vapid.privateKey,
            // The specs assert the unreleased defaults; a release dev names in wrangler.jsonc must not leak into them.
            // Specs that need a release pass their own vars.
            RUNNER_RELEASE_VERSION: '',
            RUNNER_MINIMUM_VERSION: '',
            RUNNER_RELEASE_SHA256SUMS: '',
            RUNNER_RELEASE_IMAGE_DIGEST: '',
          },
        },
      }),
    ],
    test: {
      name: 'api',
      watch: false,
      globals: true,
      include: ['src/**/*.spec.ts'],
      setupFiles: ['src/test-setup.ts'],
      reporters: ['default'],
    },
  };
});
