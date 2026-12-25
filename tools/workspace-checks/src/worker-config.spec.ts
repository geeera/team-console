import { workspaceRoot } from '@nx/devkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPLOY_ENVIRONMENTS, readWorkerConfig } from './support/wrangler-config';

/**
 * Guards on the committed Worker configuration (architect note and threat models on #6, #8, #12):
 * no secret names, no owner email, no local-only flags in any `env.*` block, and the hooks Worker never
 * gets the GitHub token. Wrangler's own reader validates the files, so config drift fails here first.
 */

const ENVIRONMENTS = DEPLOY_ENVIRONMENTS;

const SECRET_NAMES = [
  'GITHUB_TOKEN',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_CLIENT_SECRET',
  'TOKEN_ENCRYPTION_KEY',
  'WEBHOOK_SECRET',
  'VAPID_PRIVATE_KEY',
  'ROUTINE_TOKEN',
  // #114: a slot routine's trigger token and its id are Worker secrets, never vars.
  'SLOT_TOKEN',
  'SLOT_ROUTINE',
] as const;
const LOCAL_ONLY_VARS = [
  'AUTH_MODE',
  'GITHUB_MOCK',
  'GITHUB_FAKE_ORIGIN',
  'ROUTINES_FAKE_ORIGIN',
  'PUSH_FAKE_ORIGIN',
  // #668: the test JWKS that stands in for GitHub's Actions OIDC keys.
  'ACTIONS_OIDC_JWKS',
  // #800: the https origin a local stack stands in as its CONSOLE_PUBLIC_ORIGIN.
  'LOCAL_CONSOLE_ORIGIN',
] as const;

function readText(relativePath: string): string {
  return readFileSync(join(workspaceRoot, relativePath), 'utf8');
}

describe.each(['api', 'hooks'] as const)('apps/%s/wrangler.jsonc', (app) => {
  const expectedName = app === 'api' ? 'team-console' : 'team-console-hooks';

  it.each(ENVIRONMENTS)(
    'parses for env %s with the environment name, ENVIRONMENT var and the DB binding',
    (env) => {
      const config = readWorkerConfig(app, env);

      expect(config.name).toBe(`${expectedName}-${env}`);
      expect(config.vars['ENVIRONMENT']).toBe(env);
      expect(config.d1_databases).toEqual([
        expect.objectContaining({ binding: 'DB', database_name: `team-console-${env}` }),
      ]);
    },
  );

  it.each(ENVIRONMENTS)('has no secret in env %s vars', (env) => {
    const keys = Object.keys(readWorkerConfig(app, env).vars);
    for (const secret of SECRET_NAMES) {
      expect(
        keys.some((key) => key.startsWith(secret)),
        secret,
      ).toBe(false);
    }
  });

  it.each(ENVIRONMENTS)('has no local-only flag and never ENVIRONMENT=local in env %s', (env) => {
    const { vars } = readWorkerConfig(app, env);
    for (const flag of LOCAL_ONLY_VARS) {
      expect(vars, flag).not.toHaveProperty(flag);
    }
    expect(vars['ENVIRONMENT']).not.toBe('local');
  });

  it('names no secret and no e-mail address anywhere in the file, comments included', () => {
    const text = readText(`apps/${app}/wrangler.jsonc`);
    for (const secret of SECRET_NAMES) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toMatch(/mailto:|[\w.+-]+@[\w-]+\.[\w.-]+/);
  });

  it('shares one compatibility date with the other Worker (one workerd for dev, Docker and tests)', () => {
    expect(readWorkerConfig(app, 'dev').compatibility_date).toBe('2026-08-15');
  });
});

describe('api and hooks share one D1 database', () => {
  // The two Workers must point at the same D1 database per environment — api applies migrations to it
  // (see "is the only Worker that applies migrations" below), hooks only reads/writes rows in it. A drifted
  // database_id here would silently split each environment's data across two databases.
  it.each(ENVIRONMENTS)('has the same database_name and database_id for env %s', (env) => {
    const [apiDb] = readWorkerConfig('api', env).d1_databases;
    const [hooksDb] = readWorkerConfig('hooks', env).d1_databases;
    expect(apiDb?.database_name).toBe(hooksDb?.database_name);
    expect(apiDb?.database_id).toBe(hooksDb?.database_id);
  });
});

describe('apps/api/wrangler.jsonc', () => {
  // "/api/*" alone leaves "/api" and "/api/" to the SPA fallback and so outside the auth middleware (#51).
  it.each(ENVIRONMENTS)(
    'serves the SPA with the Worker first on /api, /api/*, the install identity and the design renderer in env %s',
    (env) => {
      expect(readWorkerConfig('api', env).assets).toEqual(
        expect.objectContaining({
          binding: 'ASSETS',
          not_found_handling: 'single-page-application',
          run_worker_first: [
            '/api',
            '/api/*',
            '/manifest.webmanifest',
            '/favicon.ico',
            '/brand/*',
            // #780 S3: the renderer page's CSP carries the build's script hash, so the Worker answers it.
            '/design-renderer',
            '/design-renderer/*',
          ],
        }),
      );
    },
  );

  it.each(ENVIRONMENTS)(
    'keeps ACCESS_TEAM_DOMAIN, ACCESS_AUD and ACCESS_SERVICE_TOKEN_ID empty in env %s (public repo)',
    (env) => {
      const { vars } = readWorkerConfig('api', env);
      expect(vars['ACCESS_TEAM_DOMAIN']).toBe('');
      expect(vars['ACCESS_AUD']).toBe('');
      expect(vars['ACCESS_SERVICE_TOKEN_ID']).toBe('');
    },
  );

  // Threat model #8, row 8: when #25 fills it, only an Access team domain may be the JWKS host.
  it.each(ENVIRONMENTS)('has ACCESS_TEAM_DOMAIN empty or a *.cloudflareaccess.com host in env %s', (env) => {
    const domain = readWorkerConfig('api', env).vars['ACCESS_TEAM_DOMAIN'];
    expect(
      domain === '' || (typeof domain === 'string' && /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain)),
    ).toBe(true);
  });

  // #11 threat model, row 4: the JWT subject is an https URL; a mailto: would publish the owner's address.
  it.each(ENVIRONMENTS)('keeps VAPID_PUBLIC_KEY empty and VAPID_SUBJECT an https URL in env %s', (env) => {
    const { vars } = readWorkerConfig('api', env);
    expect(vars['VAPID_PUBLIC_KEY']).toBe('');
    expect(vars['VAPID_SUBJECT']).toMatch(/^https:\/\/[^@\s]+$/);
  });

  it.each(ENVIRONMENTS)('declares no OWNER_EMAIL var in env %s — it is a Worker secret', (env) => {
    expect(readWorkerConfig('api', env).vars).not.toHaveProperty('OWNER_EMAIL');
  });

  it.each(ENVIRONMENTS)(
    'is published on workers.dev (Access sits in front of it, ADR 0001 decisions 7/14) with no preview URLs in env %s',
    (env) => {
      const config = readWorkerConfig('api', env);
      expect(config.workers_dev).toBe(true);
      expect(config.preview_urls).toBe(false);
    },
  );

  it('never sets AUTH_MODE or ENVIRONMENT=local in any env (threat model #8, row 7)', () => {
    for (const env of ENVIRONMENTS) {
      const { vars } = readWorkerConfig('api', env);
      expect(vars, env).not.toHaveProperty('AUTH_MODE');
      expect(vars['ENVIRONMENT'], env).not.toBe('local');
    }
  });

  it('allows service tokens on dev and stage only', () => {
    expect(readWorkerConfig('api', 'dev').vars['ALLOW_SERVICE_TOKEN']).toBe('true');
    expect(readWorkerConfig('api', 'stage').vars['ALLOW_SERVICE_TOKEN']).toBe('true');
    expect(readWorkerConfig('api', 'production').vars['ALLOW_SERVICE_TOKEN']).toBe('false');
  });

  it('keeps the Actions setup write path switched off on stage and production (#759 kill switch)', () => {
    expect(readWorkerConfig('api', 'stage').vars['ALLOW_ACTIONS_SETUP_WRITE']).toBe('false');
    expect(readWorkerConfig('api', 'production').vars['ALLOW_ACTIONS_SETUP_WRITE']).toBe('false');
    expect(readWorkerConfig('hooks', 'production').vars).not.toHaveProperty('ALLOW_ACTIONS_SETUP_WRITE');
  });

  it.each(ENVIRONMENTS)(
    'names its own https workers.dev origin as CONSOLE_PUBLIC_ORIGIN (#759, env %s)',
    (env) => {
      const config = readWorkerConfig('api', env);
      // The renderer's pattern (@shared/actions-workflow) is stricter still; this pins each env to its own Worker.
      expect(config.vars['CONSOLE_PUBLIC_ORIGIN']).toBe(`https://${config.name}.geeera.workers.dev`);
      expect(readWorkerConfig('hooks', env).vars).not.toHaveProperty('CONSOLE_PUBLIC_ORIGIN');
    },
  );

  // #1555: a bucket's location cannot be changed, and where stage and production files are stored is the owner's
  // decision. Until it is made, a binding there would put files in the wrong place.
  it('binds the files bucket on dev only, and never for the hooks Worker', () => {
    expect(readWorkerConfig('api', 'dev').r2_buckets).toEqual([
      { binding: 'FILES', bucket_name: 'team-console-files-dev' },
    ]);
    expect(readWorkerConfig('api', 'stage').r2_buckets).toEqual([]);
    expect(readWorkerConfig('api', 'production').r2_buckets).toEqual([]);
    for (const env of ENVIRONMENTS) {
      expect(readWorkerConfig('hooks', env).r2_buckets, env).toEqual([]);
    }
  });

  it.each(ENVIRONMENTS)('is the only Worker that applies migrations (env %s)', (env) => {
    expect(readWorkerConfig('api', env).d1_databases[0]?.migrations_dir).toBe('migrations');
    expect(readWorkerConfig('hooks', env).d1_databases[0]?.migrations_dir).toBeUndefined();
  });
});

describe('apps/hooks/wrangler.jsonc', () => {
  // #12 sends pushes with the api Worker's VAPID identity; same rule as the api (#11 threat model, row 4).
  it.each(ENVIRONMENTS)('keeps VAPID_PUBLIC_KEY empty and VAPID_SUBJECT an https URL in env %s', (env) => {
    const { vars } = readWorkerConfig('hooks', env);
    expect(vars['VAPID_PUBLIC_KEY']).toBe('');
    expect(vars['VAPID_SUBJECT']).toMatch(/^https:\/\/[^@\s]+$/);
    expect(vars['VAPID_SUBJECT']).toBe(readWorkerConfig('api', env).vars['VAPID_SUBJECT']);
  });

  // ADR 0001 decision 14: the hooks Worker is public on team-console-hooks-<env>.<account>.workers.dev — that URL
  // is the webhook target and the deploy smoke check. Turning workers_dev off here would break both.
  it.each(ENVIRONMENTS)('stays reachable on workers.dev in env %s (public webhook receiver)', (env) => {
    const config = readWorkerConfig('hooks', env);
    expect(config.workers_dev).not.toBe(false);
    expect(config.preview_urls).toBe(false);
  });
});

describe('local auth bypass', () => {
  const requiredFlags = ['--var ENVIRONMENT:local', '--var AUTH_MODE:local'];

  it('is enabled by the Dockerfile with both flags on the wrangler dev command', () => {
    const devLine = readText('Dockerfile')
      .split('\n')
      .find((line) => line.startsWith('CMD') && line.includes('wrangler dev'));
    expect(devLine).toBeDefined();
    for (const flag of requiredFlags) {
      expect(devLine, flag).toContain(flag);
    }
  });

  it('is enabled by `nx serve api` with both flags', () => {
    const project = JSON.parse(readText('apps/api/project.json')) as {
      targets: { serve: { options: { command: string } } };
    };
    for (const flag of requiredFlags) {
      expect(project.targets.serve.options.command, flag).toContain(flag);
    }
  });
});
