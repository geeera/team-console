import type { JobDispatch } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';
import { JOB_ID, sentinels } from '../testing/fake-console';
import type { JobCredential } from './credential';
import { buildJobEnv, type JobEnvInput } from './env-builder';

/** Threat model C3 cross-job row (a) and ADR 0008 decisions 4–5: the job env is built from nothing. */

const base: JobEnvInput = {
  jobId: JOB_ID,
  jobToken: sentinels.jobToken,
  projectSlug: 'team-console',
  consoleUrl: 'https://console.example',
  socketPath: '/r/jobs/J/sock/tc.sock',
  handoffFile: '/r/jobs/J/sock/handoff.md',
  home: '/r/jobs/J/home',
  tmp: '/r/jobs/J/tmp',
  toolchainPath: '/opt/tc/bin:/usr/bin:/bin',
  dispatch: 'pull',
  credential: null,
  accessSource: null,
  passthrough: [],
  givesPassthrough: true,
  source: {
    PATH: '/runner/own/path',
    HOME: '/Users/runner',
    ANTHROPIC_API_KEY: sentinels.anthropicKey,
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    GH_TOKEN: sentinels.githubToken,
    NODE_OPTIONS: '--require /tmp/evil.js',
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    PT_TEAM_APP_ID: '1234567',
  },
};

const apiKey: JobCredential = { kind: 'api-key', name: 'ANTHROPIC_API_KEY', value: sentinels.anthropicKey };
const setupToken: JobCredential = {
  kind: 'setup-token',
  name: 'CLAUDE_CODE_OAUTH_TOKEN',
  value: 'oauth-token',
};
const configDir: JobCredential = {
  kind: 'claude-config-dir',
  name: 'CLAUDE_CONFIG_DIR',
  value: '/home/job/.claude',
};

function refusalOf(input: JobEnvInput): LaunchRefusal {
  try {
    buildJobEnv(input);
  } catch (error: unknown) {
    if (error instanceof LaunchRefusal) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('env-builder (ADR 0008 decision 4)', () => {
  it('returns exactly the listed variables and inherits none of the runner’s', () => {
    const { env, passedThrough } = buildJobEnv(base);
    expect(env).toEqual({
      TC_API_URL: 'http://tc/api/v1',
      TC_RUNNER_SOCKET: '/r/jobs/J/sock/tc.sock',
      TC_JOB_TOKEN: sentinels.jobToken,
      TC_JOB_ID: JOB_ID,
      TC_PROJECT: 'team-console',
      TC_CONSOLE_URL: 'https://console.example',
      TC_HANDOFF_FILE: '/r/jobs/J/sock/handoff.md',
      HOME: '/r/jobs/J/home',
      TMPDIR: '/r/jobs/J/tmp',
      CLAUDE_CODE_TMPDIR: '/r/jobs/J/tmp',
      PATH: '/opt/tc/bin:/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      TZ: 'UTC',
      DISABLE_AUTOUPDATER: '1',
    });
    expect(passedThrough).toEqual([]);
  });

  it('names the job by its id, which no credential rule would let a passthrough set (ADR 0010 decision 6)', () => {
    const { env } = buildJobEnv({ ...base, source: { ...base.source, TC_JOB_ID: 'from-the-runner' } });
    expect(env['TC_JOB_ID']).toBe(JOB_ID);
    expect(env['TC_JOB_ID']).not.toBe(env['TC_JOB_TOKEN']);
  });

  it('adds an allow-listed passthrough name and reports it for the notice', () => {
    const { env, passedThrough } = buildJobEnv({ ...base, passthrough: ['PT_TEAM_APP_ID', 'PT_UNSET'] });
    expect(env['PT_TEAM_APP_ID']).toBe('1234567');
    expect('PT_UNSET' in env).toBe(false);
    expect(passedThrough).toEqual(['PT_TEAM_APP_ID']);
  });

  it('gives a job that takes no passthrough none of the names, and still refuses a refused one (#1567)', () => {
    const none = { ...base, givesPassthrough: false };
    const { env, passedThrough } = buildJobEnv({ ...none, passthrough: ['PT_TEAM_APP_ID'] });
    expect('PT_TEAM_APP_ID' in env).toBe(false);
    expect(passedThrough).toEqual([]);
    expect(refusalOf({ ...none, passthrough: ['GH_TOKEN'] }).reason).toBe('env-passthrough-refused');
  });

  it.each([
    ['GH_TOKEN', '*_TOKEN'],
    ['OPENAI_API_KEY', '*_API_KEY'],
    ['MY_SECRET_VALUE', '*SECRET*'],
    ['ANTHROPIC_API_KEY', '*_API_KEY'],
    ['ANTHROPIC_BASE_URL', 'ANTHROPIC_*'],
    ['CLAUDE_CODE_OAUTH_TOKEN', '*_TOKEN'],
    ['CLAUDE_CONFIG_DIR', 'CLAUDE_*'],
    ['TC_EXTRA', 'TC_*'],
    ['TC_JOB_ID', 'TC_*'],
    ['SIGNING_KEY', '*_KEY'],
    ['NPM_PAT', '*_PAT'],
    ['DB_PASSWORD', '*_PASSWORD'],
    ['GOOGLE_APPLICATION_CREDENTIALS', '*CREDENTIAL*'],
    ['SSH_AUTH_SOCK', 'SSH_AUTH_SOCK'],
    ['NODE_OPTIONS', 'NODE_OPTIONS'],
    ['DYLD_INSERT_LIBRARIES', 'DYLD_*'],
    ['LD_PRELOAD', 'LD_*'],
    ['PYTHONPATH', 'PYTHON*'],
    ['PYTHONSTARTUP', 'PYTHON*'],
    ['HTTPS_PROXY', '*_PROXY'],
    ['ALL_PROXY', '*_PROXY'],
    ['NO_PROXY', '*_PROXY'],
    ['SSL_CERT_FILE', 'SSL_CERT_*'],
    ['SSL_CERT_DIR', 'SSL_CERT_*'],
    ['REQUESTS_CA_BUNDLE', 'REQUESTS_CA_BUNDLE'],
    ['CURL_CA_BUNDLE', 'CURL_CA_BUNDLE'],
    ['NODE_EXTRA_CA_CERTS', 'NODE_EXTRA_CA_CERTS'],
    ['GIT_SSH_COMMAND', 'GIT_*'],
    ['GIT_CONFIG_GLOBAL', 'GIT_*'],
    ['GH_HOST', 'GH_*'],
    ['GH_CONFIG_DIR', 'GH_*'],
    ['PT_GITHUB_API', 'PT_GITHUB_API'],
    ['PT_REPO', 'PT_REPO'],
    ['PT_NTFY_SERVER', 'PT_NTFY_SERVER'],
    ['PT_NTFY_TOPIC', 'PT_NTFY_TOPIC'],
  ])('refuses the passthrough name %s (%s)', (name, label) => {
    const refusal = refusalOf({ ...base, passthrough: ['PT_TEAM_APP_ID', name] });
    expect(refusal.reason).toBe('env-passthrough-refused');
    expect(refusal.message).toContain(label);
  });

  it.each([
    'PT_TEAM_APP_ID',
    'PT_TEAM_APP_INSTALLATION_ID',
    'PT_REVIEW_APP_ID',
    'PT_REVIEW_APP_INSTALLATION_ID',
  ])('still passes the bot identity name %s through (#1567)', (name) => {
    const { passedThrough } = buildJobEnv({ ...base, passthrough: [name], source: { [name]: '1' } });
    expect(passedThrough).toEqual([name]);
  });

  it.each(['HOME', 'PATH', 'LANG', 'lower_case', 'BAD-NAME', ''])(
    'refuses %j as a passthrough name (reserved or malformed)',
    (name) => {
      expect(refusalOf({ ...base, passthrough: [name] }).reason).toBe('env-passthrough-refused');
    },
  );

  it('sets the one credential variable from decision 5', () => {
    expect(buildJobEnv({ ...base, credential: apiKey }).env['ANTHROPIC_API_KEY']).toBe(
      sentinels.anthropicKey,
    );
    expect(buildJobEnv({ ...base, credential: setupToken }).env['CLAUDE_CODE_OAUTH_TOKEN']).toBe(
      'oauth-token',
    );
  });

  it('refuses a credential under another variable name', () => {
    const refusal = refusalOf({ ...base, credential: { ...apiKey, name: 'NODE_OPTIONS' } });
    expect(refusal.reason).toBe('credential-not-allowed');
  });

  it.each<[JobCredential, JobDispatch]>([
    [setupToken, 'hosted'],
    [setupToken, 'actions'],
    [configDir, 'hosted'],
    [configDir, 'actions'],
  ])('refuses a Claude OAuth credential (%o) on a %s job', (credential, dispatch) => {
    expect(refusalOf({ ...base, credential, dispatch }).reason).toBe('oauth-on-hosted');
  });

  it('allows an API key on a hosted or Actions job', () => {
    expect(
      buildJobEnv({ ...base, credential: apiKey, dispatch: 'actions' }).env['ANTHROPIC_API_KEY'],
    ).toBeDefined();
    expect(
      buildJobEnv({ ...base, credential: apiKey, dispatch: 'hosted' }).env['ANTHROPIC_API_KEY'],
    ).toBeDefined();
  });

  it('never names a value in a refusal', () => {
    const refusal = refusalOf({ ...base, passthrough: ['GH_TOKEN'] });
    expect(refusal.message).not.toContain(sentinels.githubToken);
  });
});

describe('env-builder against the claim’s access source (ADR 0009 T7)', () => {
  const CLAUDE_LOGIN = ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'];
  const API_ACCOUNT = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'];

  it('api_key: runs on the API key and passes no Claude login', () => {
    const { env } = buildJobEnv({ ...base, accessSource: 'api_key', credential: apiKey });
    expect(env['ANTHROPIC_API_KEY']).toBe(sentinels.anthropicKey);
    for (const name of CLAUDE_LOGIN) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it.each([setupToken, configDir])('api_key: refuses the %o credential by its kind', (credential) => {
    const refusal = refusalOf({ ...base, accessSource: 'api_key', credential });
    expect(refusal.reason).toBe('credential-source-mismatch');
    expect(refusal.message).toBe(
      `the ${credential.kind} credential does not match the project's api_key access source`,
    );
    expect(refusal.message).not.toContain(credential.value);
  });

  it('api_key: refuses a runner with no credential, which would fall back to the host’s Claude login', () => {
    expect(refusalOf({ ...base, accessSource: 'api_key', credential: null }).reason).toBe(
      'credential-source-mismatch',
    );
  });

  it.each([setupToken, configDir])(
    'subscription: runs on the %o login and strips every API-account variable',
    (credential) => {
      const { env } = buildJobEnv({ ...base, accessSource: 'subscription', credential });
      expect(env[credential.name]).toBe(credential.value);
      for (const name of API_ACCOUNT) {
        expect(env).not.toHaveProperty(name);
      }
    },
  );

  it('subscription: the host’s own sign-in (no credential) is allowed and gets no API variable', () => {
    const { env } = buildJobEnv({ ...base, accessSource: 'subscription', credential: null });
    for (const name of [...API_ACCOUNT, ...CLAUDE_LOGIN]) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it('subscription: refuses an API key, naming the kind only (sentinel)', () => {
    const refusal = refusalOf({ ...base, accessSource: 'subscription', credential: apiKey });
    expect(refusal.reason).toBe('credential-source-mismatch');
    expect(refusal.message).toBe(
      "the api-key credential does not match the project's subscription access source",
    );
    expect(refusal.message).not.toContain(sentinels.anthropicKey);
  });

  it('subscription: an API-account name never passes through, even from the allow-list', () => {
    for (const name of API_ACCOUNT) {
      expect(refusalOf({ ...base, accessSource: 'subscription', passthrough: [name] }).reason).toBe(
        'env-passthrough-refused',
      );
    }
  });
});
