import type { ApiEnv } from '../env';

type OriginEnv = Pick<ApiEnv, 'ENVIRONMENT' | 'CONSOLE_PUBLIC_ORIGIN' | 'LOCAL_CONSOLE_ORIGIN'>;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The alias is honoured on ENVIRONMENT=local alone; a deployed Worker never reads it, whatever its vars say. */
function localAliasOf(env: Pick<ApiEnv, 'ENVIRONMENT' | 'LOCAL_CONSOLE_ORIGIN'>): string | null {
  const alias = env.LOCAL_CONSOLE_ORIGIN?.trim() ?? '';
  return env.ENVIRONMENT === 'local' && alias !== '' ? alias : null;
}

/** The origin the rendered runner workflow names: `CONSOLE_PUBLIC_ORIGIN`, or on a local stack its alias. */
export function consoleOriginOf(env: OriginEnv): string {
  return localAliasOf(env) ?? env.CONSOLE_PUBLIC_ORIGIN ?? '';
}

/**
 * The origin a request arrived on, as the readiness comparison sees it. A local stack is served on a loopback port,
 * which can never equal an `https` origin without a port, so a loopback request stands in for the alias there.
 */
export function requestOriginOf(env: OriginEnv, requestUrl: string): string {
  const url = new URL(requestUrl);
  const alias = localAliasOf(env);
  return alias !== null && LOOPBACK_HOSTS.has(url.hostname) ? alias : url.origin;
}
