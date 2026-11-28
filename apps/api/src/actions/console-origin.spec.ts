import { LOCAL_STACK_CONSOLE_ORIGIN, renderRunnerWorkflow } from '@shared/actions-workflow';
import { describe, expect, it } from 'vitest';
import fixtures from '../../../../libs/worker/github/fixtures/mock-github.json';
import { consoleOriginOf, requestOriginOf } from './console-origin';

const DEPLOYED = 'https://team-console-dev.geeera.workers.dev';
const LOOPBACK_URL = 'http://127.0.0.1:8300/api/v1/projects/x/actions-setup';

describe('the local console origin alias (#800)', () => {
  it('names the alias and counts a loopback request as arriving on it on ENVIRONMENT=local', () => {
    const env = {
      ENVIRONMENT: 'local',
      CONSOLE_PUBLIC_ORIGIN: DEPLOYED,
      LOCAL_CONSOLE_ORIGIN: LOCAL_STACK_CONSOLE_ORIGIN,
    };
    expect(consoleOriginOf(env)).toBe(LOCAL_STACK_CONSOLE_ORIGIN);
    expect(requestOriginOf(env, LOOPBACK_URL)).toBe(LOCAL_STACK_CONSOLE_ORIGIN);
    expect(requestOriginOf(env, 'https://elsewhere.example.com/x')).toBe('https://elsewhere.example.com');
  });

  it.each(['dev', 'stage', 'production'])(
    'is ignored on %s even when the variable is set: the configured origin stays the only one',
    (environment) => {
      const env = {
        ENVIRONMENT: environment,
        CONSOLE_PUBLIC_ORIGIN: DEPLOYED,
        LOCAL_CONSOLE_ORIGIN: LOCAL_STACK_CONSOLE_ORIGIN,
      };
      expect(consoleOriginOf(env)).toBe(DEPLOYED);
      expect(requestOriginOf(env, LOOPBACK_URL)).toBe('http://127.0.0.1:8300');
    },
  );

  it('changes nothing on a local stack without the variable', () => {
    const env = { ENVIRONMENT: 'local', CONSOLE_PUBLIC_ORIGIN: DEPLOYED };
    expect(consoleOriginOf(env)).toBe(DEPLOYED);
    expect(requestOriginOf(env, LOOPBACK_URL)).toBe('http://127.0.0.1:8300');
  });
});

describe('the mock repository of the local stack (#800)', () => {
  it('holds the runner workflow exactly as the console renders it for the local origin', async () => {
    const rendered = await renderRunnerWorkflow({
      consoleOrigin: LOCAL_STACK_CONSOLE_ORIGIN,
      environment: 'local',
    });
    if (!rendered.ok) {
      throw new Error(rendered.detail);
    }
    const files: Readonly<Record<string, string>> = fixtures.repositories['geeera/team-console'].files;
    // Regenerate the fixture's `.github/workflows/team-console-runner.yml` entry when the template or its pins change.
    expect(files['.github/workflows/team-console-runner.yml']).toBe(rendered.rendering.text);
  });
});
