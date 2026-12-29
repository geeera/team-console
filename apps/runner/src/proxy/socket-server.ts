import { chmod, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { problemTypeOf } from '@shared/contracts';
import { redactedJsonBody } from '../client/redact';
import {
  ConsoleRedirectedError,
  FILE_IDLE_TIMEOUT_MS,
  FileReadStopped,
  type ForwardRequest,
  type ForwardResponse,
  type ForwardStream,
  type JobCredential,
} from '../client/runner-client';
import { ensurePrivateDir, pathExists } from '../config/private-files';
import { isPushRefusal, type JobPusher, type PushRefusal } from '../jobs/job-pusher';
import type { JobRegistry } from './job-registry';
import { isSignRefusal, signVerdict, type KeyAgentDeps, type SignRefusal } from './key-agent';
import { pathClassOf, routeOf, type PathClass, type ProxyJob, type ProxyRefusal } from './router';

/**
 * A job's one way to the console (ADR 0006 R4, architect note on #468 decision 6 — not ADR 0008, whose decision 6
 * is billing; see #584): HTTP over a Unix socket at `jobs/<id>/sock/tc.sock`, one socket per job, no TCP port
 * ever. Node has no `getpeereid` without a native addon (ruled out by the same note's decision 1, "no runtime
 * dependencies"), so the peer check is the socket's directory and mode (only the job's user reaches it;
 * in the `user` backend only `sock/` is `_tcrunner:_tcjob 0750`, the home above it is 0710 and the socket 0660)
 * plus the job token: every request's `Bearer tcj_…` must be the token of the job this socket was opened for.
 * Anything else is 401/403 with a `notice` on that job.
 * Requests and responses are never logged; a notice names the method, a path class and the status only.
 */

/** Architect note on #468, decision 6 — not ADR 0008, whose decision 6 is billing; see #584. */
export const PROXY_BODY_MAX_BYTES = 256 * 1024;
/** A sign request is five short members; a few hundred bytes. A push request has none. */
export const SIGN_VERDICT_BODY_MAX_BYTES = 4096;
/** `sun_path` holds 104 bytes on macOS (108 on Linux), the terminating NUL included. */
export const SOCKET_PATH_MAX_BYTES = 103;
/** Files a job may have open at once: each holds a connection to the console, and a job reads them one by one. */
export const JOB_FILE_STREAMS_MAX = 4;
const REQUEST_TIMEOUT_MS = 60_000;
const BEARER = /^Bearer[ ]+(\S+)$/;
/** Request headers a job may send on; the credentials are the runner's to add. */
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'content-type',
  'idempotency-key',
  'if-match',
  'if-none-match',
] as const;
/** What a file read may send on: nothing else means anything there. */
const FORWARDED_FILE_REQUEST_HEADERS = ['accept', 'range'] as const;

export type ProxyNoticeReason =
  | ProxyRefusal
  | SignRefusal
  | PushRefusal
  | 'token-missing'
  | 'token-unknown'
  | 'token-foreign'
  | 'body-too-large'
  | 'body-not-json'
  | 'limits-runner-only'
  | 'console-redirected'
  | 'file-streams-limit';

export interface ProxyNotice {
  readonly proxy: 'refused';
  readonly method: string;
  readonly pathClass: PathClass;
  readonly status: number;
  readonly reason: ProxyNoticeReason;
}

/** What the socket needs from the runner client: forwarding with the runner's credentials added. */
export interface ProxyForwarder {
  forwardForProject(job: JobCredential, request: ForwardRequest): Promise<ForwardResponse>;
  forwardForRunnerJob(request: ForwardRequest): Promise<ForwardResponse>;
  forwardFile(job: JobCredential, request: ForwardRequest): Promise<ForwardStream>;
}

export interface JobSocketOptions {
  readonly socketPath: string;
  readonly job: ProxyJob;
  readonly registry: JobRegistry;
  readonly forwarder: ProxyForwarder;
  /** Posts a `notice` event on the job (the runner client's `events`). */
  readonly notice: (jobId: string, notice: ProxyNotice) => Promise<void>;
  /** A failure the socket cannot answer to the job (a notice that did not post, an upstream error). */
  readonly onError: (error: unknown) => void;
  /** The socket file's mode; 0600 (the runner's user only) unless a backend opens it to its job user. */
  readonly socketMode?: number | undefined;
  readonly maxBodyBytes?: number;
  /** How long a job may leave a file's bytes unread before the socket drops the call. */
  readonly fileIdleTimeoutMs?: number;
  /**
   * The key agent's settings (#1104): without them `/ops/sign-verdict` answers 503 `role-key-unavailable`. Whether
   * this job may sign at all is the registry's entry, never this option.
   */
  readonly keyAgent?: KeyAgentDeps | undefined;
  /** A verdict was signed: ids and enums only, for the job's own events. */
  readonly onSigned?: ((jobId: string, signed: { role: string; roleKeyId: number }) => void) | undefined;
  /** Pushes the job's branch for it (#1371); without it `/ops/push` answers 501. */
  readonly pusher?: Pick<JobPusher, 'push'> | undefined;
  readonly onPushed?: ((jobId: string, pushed: { branch: string; sha: string }) => void) | undefined;
}

export interface JobSocket {
  readonly path: string;
  readonly server: Server;
  close(): Promise<void>;
}

class BodyTooLarge extends Error {}

function sendProblem(
  response: ServerResponse,
  status: number,
  slug: string,
  title: string,
  detail?: string,
): void {
  const body = JSON.stringify({
    type: problemTypeOf(slug),
    title,
    status,
    ...(detail === undefined ? {} : { detail }),
  });
  response.writeHead(status, {
    'Content-Type': 'application/problem+json',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}

/** The job's end closed before the file did; the pipeline reports either end's error, or both as one. */
const isJobGone = (error: unknown): boolean =>
  (error instanceof AggregateError && error.errors.every(isJobGone)) ||
  error instanceof FileReadStopped ||
  (error instanceof Error && 'code' in error && error.code === 'ERR_STREAM_PREMATURE_CLOSE');

function titleOf(status: number, reason: ProxyNoticeReason): string {
  if (reason === 'console-redirected') {
    return 'The console address answered with a redirect to a sign-in page, so the call did not reach the console';
  }
  return status === 401 ? 'Unauthorized' : 'Refused by the runner';
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(request.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BodyTooLarge();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > maxBytes) {
      throw new BodyTooLarge();
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function forwardedHeadersOf(request: IncomingMessage, names: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of names) {
    const value = request.headers[name];
    if (typeof value === 'string') {
      headers[name] = value;
    }
  }
  return headers;
}

/**
 * A JSON body after the redactor, `null` for none, or `undefined` when it is not JSON (refused). A project write is
 * redacted `strict` (#583): a whole token is still masked, but a finding or runbook that only names a prefix
 * (`PRIVATE KEY`, `sk-ant-…`) is stored as the job wrote it instead of being silently rewritten. The job's run log
 * (events, heartbeat) stays `loose`, the log-grade mode.
 */
function redactedBodyOf(
  raw: Buffer,
  contentType: string | undefined,
  kind: 'project' | 'runner-job',
): string | null | undefined {
  if (raw.length === 0) {
    return null;
  }
  if (contentType === undefined || !/^application\/(?:[a-z.+-]+\+)?json\b/i.test(contentType)) {
    return undefined;
  }
  try {
    return redactedJsonBody(
      JSON.parse(raw.toString('utf8')) as unknown,
      kind === 'project' ? 'strict' : 'loose',
    );
  } catch {
    return undefined;
  }
}

const isJobHeartbeat = (route: { readonly kind: string; readonly pathAndQuery?: string }): boolean =>
  route.kind === 'runner-job' && route.pathAndQuery?.endsWith('/heartbeat') === true;

/**
 * A JSON object body with a `limits` member (#1326), whatever its value. Any JSON media type counts (`+json` too), as
 * the body check above admits them.
 */
function carriesLimits(raw: Buffer, contentType: string | undefined): boolean {
  if (contentType === undefined || !/^application\/(?:[a-z.+-]+\+)?json\b/i.test(contentType)) {
    return false;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    // Not JSON: the body check above has already refused it.
    return false;
  }
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, 'limits')
  );
}

/** A JSON body as parsed, or `undefined` when it is not JSON; nothing is redacted, since nothing is forwarded. */
function jsonOf(raw: Buffer, contentType: string | undefined): unknown {
  if (contentType === undefined || !/^application\/json\b/i.test(contentType)) {
    return undefined;
  }
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

const isEmptyObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;

export async function startJobSocket(options: JobSocketOptions): Promise<JobSocket> {
  const { socketPath, job, registry, forwarder } = options;
  if (Buffer.byteLength(socketPath) > SOCKET_PATH_MAX_BYTES) {
    throw new Error(
      `socket path is longer than ${String(SOCKET_PATH_MAX_BYTES)} bytes; choose a shorter TC_RUNNER_HOME`,
    );
  }
  await ensurePrivateDir(dirname(socketPath));
  if (await pathExists(socketPath)) {
    // A leftover could be another process's socket; the runner never reuses or deletes one it did not create.
    throw new Error(`${socketPath} already exists`);
  }
  const maxBodyBytes = options.maxBodyBytes ?? PROXY_BODY_MAX_BYTES;
  let openFiles = 0;

  const refuse = async (
    response: ServerResponse,
    method: string,
    pathClass: PathClass,
    status: number,
    reason: ProxyNoticeReason,
    detail?: string,
  ): Promise<void> => {
    sendProblem(
      response,
      status,
      // An op's refusals carry their own slugs (`verdict-binding`, `push-refused`, …), as the console's do.
      pathClass === 'op' && (isSignRefusal(reason) || isPushRefusal(reason)) ? reason : `proxy-${reason}`,
      titleOf(status, reason),
      detail,
    );
    try {
      await options.notice(job.id, { proxy: 'refused', method, pathClass, status, reason });
    } catch (error: unknown) {
      options.onError(error);
    }
  };

  /** The console gave no answer to pass on: a redirect is named, since the job can say what to open (#1616). */
  const unanswered = async (
    response: ServerResponse,
    method: string,
    pathClass: PathClass,
    error: unknown,
  ): Promise<void> => {
    options.onError(error);
    if (error instanceof ConsoleRedirectedError) {
      return refuse(response, method, pathClass, 502, 'console-redirected');
    }
    sendProblem(response, 502, 'console-unreachable', 'Bad Gateway');
  };

  /** An op's body, or `null` when it was too large and the answer is already sent. */
  const opBodyOf = async (
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<Buffer | null> => {
    try {
      return await readBody(request, SIGN_VERDICT_BODY_MAX_BYTES);
    } catch (error: unknown) {
      if (error instanceof BodyTooLarge) {
        response.setHeader('Connection', 'close');
        await refuse(response, method, 'op', 413, 'body-too-large');
        return null;
      }
      throw error;
    }
  };

  /** `/ops/push` (#1371): "push my branch" and nothing more, so a body that says anything is refused. */
  const pushOp = async (
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<void> => {
    if (options.pusher === undefined) {
      sendProblem(response, 501, 'not-yet', 'Not Implemented');
      return;
    }
    const raw = await opBodyOf(request, response, method);
    if (raw === null) {
      return;
    }
    if (raw.length > 0 && !isEmptyObject(jsonOf(raw, request.headers['content-type']))) {
      return refuse(response, method, 'op', 422, 'push-invalid', 'a push request takes no members');
    }
    const outcome = await options.pusher.push();
    if (!outcome.ok) {
      return refuse(response, method, 'op', outcome.status, outcome.reason, outcome.detail);
    }
    const pushed = { branch: outcome.branch, sha: outcome.sha };
    const body = JSON.stringify(pushed);
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    response.end(body);
    options.onPushed?.(job.id, pushed);
  };

  /** `/ops/sign-verdict`: never forwarded, never logged; the answer is the signed payload or one refusal slug. */
  const signOp = async (
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
    bearer: string,
  ): Promise<void> => {
    const raw = await opBodyOf(request, response, method);
    if (raw === null) {
      return;
    }
    const input = jsonOf(raw, request.headers['content-type']);
    if (input === undefined) {
      return refuse(response, method, 'op', 415, 'body-not-json');
    }
    const entry = registry.entryOfToken(bearer);
    if (entry === null || options.keyAgent === undefined) {
      return refuse(response, method, 'op', 503, 'role-key-unavailable');
    }
    const presented =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>)['jobToken']
        : undefined;
    const tokenOwner = typeof presented === 'string' ? registry.entryOfToken(presented) : null;
    const outcome = signVerdict(entry, tokenOwner, input, options.keyAgent);
    if (!outcome.ok) {
      return refuse(response, method, 'op', outcome.status, outcome.reason);
    }
    const body = JSON.stringify(outcome.answer);
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    response.end(body);
    options.onSigned?.(job.id, { role: outcome.role, roleKeyId: outcome.answer.roleKeyId });
  };

  /** An attached file (#1555): passed on as it arrives, both ends timed, and cut off if either fails midway. */
  const streamFile = async (
    request: IncomingMessage,
    response: ServerResponse,
    pathAndQuery: string,
    bearer: string,
  ): Promise<void> => {
    let answer: ForwardStream;
    try {
      answer = await forwarder.forwardFile(
        { id: job.id, token: bearer },
        {
          method: 'GET',
          pathAndQuery,
          headers: forwardedHeadersOf(request, FORWARDED_FILE_REQUEST_HEADERS),
          body: null,
        },
      );
    } catch (error: unknown) {
      return unanswered(response, 'GET', 'project', error);
    }
    // Before the pipeline: a job gone by now, or one that stops reading, must not keep the console's stream open.
    response.once('close', () => answer.cancel());
    response.setTimeout(options.fileIdleTimeoutMs ?? FILE_IDLE_TIMEOUT_MS, () => response.destroy());
    response.writeHead(answer.status, answer.headers);
    try {
      await pipeline(answer.body, response);
    } catch (error: unknown) {
      if (!isJobGone(error)) {
        throw error;
      }
    } finally {
      answer.cancel();
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? 'GET';
    const target = request.url ?? '';
    const bearer = BEARER.exec(request.headers.authorization?.trim() ?? '')?.[1];
    if (bearer === undefined) {
      return refuse(response, method, pathClassOf(target), 401, 'token-missing');
    }
    const owner = registry.jobOfToken(bearer);
    if (owner === null) {
      return refuse(response, method, pathClassOf(target), 401, 'token-unknown');
    }
    if (owner.id !== job.id) {
      return refuse(response, method, pathClassOf(target), 401, 'token-foreign');
    }

    const route = routeOf(method, target, job);
    if (route.kind === 'refused') {
      return refuse(response, method, route.pathClass, route.status, route.reason);
    }
    if (route.kind === 'op') {
      return route.op === 'push'
        ? pushOp(request, response, method)
        : signOp(request, response, method, bearer);
    }

    if (route.kind === 'file') {
      if (openFiles >= JOB_FILE_STREAMS_MAX) {
        response.setHeader('Retry-After', '1');
        return refuse(response, method, 'project', 429, 'file-streams-limit');
      }
      openFiles += 1;
      try {
        return await streamFile(request, response, route.pathAndQuery, bearer);
      } finally {
        openFiles -= 1;
      }
    }

    let raw: Buffer;
    try {
      raw = await readBody(request, maxBodyBytes);
    } catch (error: unknown) {
      if (error instanceof BodyTooLarge) {
        response.setHeader('Connection', 'close');
        return refuse(response, method, route.kind, 413, 'body-too-large');
      }
      throw error;
    }
    const body = redactedBodyOf(raw, request.headers['content-type'], route.kind);
    if (body === undefined) {
      return refuse(response, method, route.kind, 415, 'body-not-json');
    }
    // #1326: usage readings set the runner's cap, so a job that tries to write them is refused out loud (and noticed),
    // not only stripped like any other heartbeat body.
    if (isJobHeartbeat(route) && carriesLimits(raw, request.headers['content-type'])) {
      return refuse(response, method, route.kind, 403, 'limits-runner-only');
    }
    const forwarded: ForwardRequest = {
      method,
      pathAndQuery: route.pathAndQuery,
      headers: forwardedHeadersOf(request, FORWARDED_REQUEST_HEADERS),
      // A job's own beat extends the lease and nothing else: the watch report is the runner's to write (#1320), and
      // the console cannot tell a forwarded beat from the runner's, so the job's body never reaches it.
      body: isJobHeartbeat(route) ? null : body,
    };
    let answer: ForwardResponse;
    try {
      answer =
        route.kind === 'project'
          ? await forwarder.forwardForProject({ id: job.id, token: bearer }, forwarded)
          : await forwarder.forwardForRunnerJob(forwarded);
    } catch (error: unknown) {
      return unanswered(response, method, route.kind, error);
    }
    response.writeHead(answer.status, { ...answer.headers, 'Content-Length': answer.body.length });
    response.end(answer.body);
  };

  const server = createServer({ requestTimeout: REQUEST_TIMEOUT_MS }, (request, response) => {
    handle(request, response).catch((error: unknown) => {
      options.onError(error);
      if (!response.headersSent) {
        sendProblem(response, 500, 'runner-proxy-failed', 'Internal Server Error');
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // A path, never a port: R4 (no TCP loopback listener a same-host process could reach).
    server.listen({ path: socketPath, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  await chmod(socketPath, options.socketMode ?? 0o600);

  return {
    path: socketPath,
    server,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
        server.closeAllConnections();
      });
      await rm(socketPath, { force: true });
    },
  };
}
