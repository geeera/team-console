import { createServer, request as httpRequest } from 'node:http';

/**
 * A stand-in for Cloudflare Access in front of the console (#1616): `/api/v1/runner/*` passes, every other path is
 * answered with a redirect to a sign-in page, as an Access application with that one bypass does.
 */
export interface AccessFront {
  readonly origin: string;
  /** `METHOD path` of every call, query left out, in order. */
  readonly passed: string[];
  readonly redirected: string[];
  close(): Promise<void>;
}

export const SIGN_IN_URL = 'https://sign-in.example/cdn-cgi/access/login?kid=perimeter-hint';

const RUNNER_PATHS = /^\/api\/v1\/runner\//;

export async function startAccessFront(upstream: string, lets: RegExp = RUNNER_PATHS): Promise<AccessFront> {
  const passed: string[] = [];
  const redirected: string[] = [];
  const server = createServer((request, response) => {
    const target = request.url ?? '/';
    const path = target.split('?')[0] ?? target;
    const line = `${request.method ?? 'GET'} ${path}`;
    if (!lets.test(path)) {
      redirected.push(line);
      response.writeHead(302, { Location: SIGN_IN_URL, 'Set-Cookie': 'CF_AppSession=perimeter' });
      response.end('<html>Sign in</html>');
      return;
    }
    passed.push(line);
    const onward = httpRequest(
      `${upstream}${target}`,
      { method: request.method, headers: { ...request.headers, host: new URL(upstream).host } },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    onward.on('error', () => {
      response.writeHead(502).end();
    });
    request.pipe(onward);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the stand-in has no port');
  }
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    passed,
    redirected,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
        server.closeAllConnections();
      }),
  };
}
