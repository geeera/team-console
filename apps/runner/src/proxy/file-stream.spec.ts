import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import {
  Agent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ATTACHMENT_FILE_MAX_BYTES } from '@shared/contracts';
import { RunnerClient } from '../client/runner-client';
import { JOB_ID, OTHER_JOB_ID, RUNNER_ID } from '../testing/fake-console';
import { sendOnSocket } from '../testing/socket-request';
import { JobRegistry } from './job-registry';
import { JOB_FILE_STREAMS_MAX, startJobSocket, type JobSocket, type ProxyNotice } from './socket-server';

/** The real socket and the real client in front of an HTTP server standing in for the console (#1555 slice 3). */
describe('an attached file through the job socket', () => {
  const job = { id: JOB_ID, projectSlug: 'team-console' };
  const token = `tcj_${'a'.repeat(43)}`;
  const content = `/api/v1/projects/team-console/attachments/${OTHER_JOB_ID}/content`;
  let dir: string;
  let socket: JobSocket;
  let upstream: Server;
  let answer: RequestListener;
  let seen: IncomingMessage[];
  let errors: unknown[];
  let notices: ProxyNotice[];

  beforeEach(async () => {
    seen = [];
    errors = [];
    notices = [];
    upstream = createServer((request, response) => {
      seen.push(request);
      answer(request, response);
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    dir = await mkdtemp(join(tmpdir(), 'tcf-'));
    await mkdir(join(dir, 'j'), { mode: 0o700 });
    const registry = new JobRegistry();
    registry.register({ ...job, kind: 'task', role: 'dev', review: null }, token);
    socket = await startJobSocket({
      socketPath: join(dir, 'j', 'sock', 'tc.sock'),
      job,
      registry,
      forwarder: new RunnerClient({
        apiUrl: `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}`,
        runnerId: RUNNER_ID,
        audience: 'team-console:local',
        privateKey: generateKeyPairSync('ed25519').privateKey,
        fileIdleTimeoutMs: 150,
      }),
      notice: async (_jobId, notice) => {
        notices.push(notice);
      },
      onError: (error) => errors.push(error),
      fileIdleTimeoutMs: 150,
    });
  });

  afterEach(async () => {
    await socket.close();
    upstream.closeAllConnections();
    upstream.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** The answer's head, before its body has ended. */
  const open = async (headers: OutgoingHttpHeaders = {}, query = ''): Promise<IncomingMessage> => {
    const request = httpRequest({
      socketPath: socket.path,
      path: `${content}${query}`,
      headers: { Authorization: `Bearer ${token}`, ...headers },
    });
    request.end();
    const [response] = (await once(request, 'response')) as [IncomingMessage];
    return response;
  };
  const sizeOf = async (response: IncomingMessage): Promise<number> => {
    let size = 0;
    for await (const chunk of response) {
      size += (chunk as Buffer).length;
    }
    return size;
  };

  it('passes the bytes on as they arrive, and says to the console that it does', async () => {
    let finish = (): void => undefined;
    answer = (_request, response) => {
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': 6,
        'Content-Disposition': 'inline; filename="file"',
        'Set-Cookie': 'tc=1',
      });
      response.write('abc');
      finish = () => response.end('def');
    };
    const response = await open({ 'X-Runner-Proxy': 'forged', 'X-Runner-Jwt': 'forged' });
    const [first] = (await once(response, 'data')) as [Buffer];

    expect(first.toString()).toBe('abc');
    expect(response.headers).toMatchObject({
      'content-type': 'image/png',
      'content-length': '6',
      'content-disposition': 'inline; filename="file"',
    });
    expect(response.headers).not.toHaveProperty('set-cookie');
    finish();
    expect(await sizeOf(response)).toBe(3);
    expect(seen[0]?.headers).toMatchObject({
      authorization: `Bearer ${token}`,
      'x-runner-proxy': 'stream',
      'accept-encoding': 'identity',
    });
    expect(seen[0]?.headers['x-runner-jwt']).toMatch(/^eyJ/);
    expect(errors).toEqual([]);
  });

  describe('on the runner’s own path (#1616)', () => {
    const door = `/api/v1/runner/jobs/${JOB_ID}/project/attachments/${OTHER_JOB_ID}/content`;
    const refusal = JSON.stringify({
      type: 'https://team-console/problems/runner-jwt-invalid',
      title: 'Unauthorized',
      status: 401,
    });
    const refuse = (response: ServerResponse, headers: OutgoingHttpHeaders = {}): unknown =>
      response.writeHead(401, { 'Content-Type': 'application/problem+json', ...headers }).end(refusal);

    it('asks there, the query kept', async () => {
      answer = (_request, response) => response.end('abc');
      expect(await sizeOf(await open({}, '?download=1'))).toBe(3);
      expect(seen.map((request) => request.url)).toEqual([`${door}?download=1`]);
    });

    it('asks an older console again on the project path, once, with its range and a fresh JWT', async () => {
      answer = (request, response) =>
        request.url === door ? refuse(response) : response.writeHead(206, { 'Content-Length': 2 }).end('cd');
      const response = await open({ Range: 'bytes=2-3' });

      expect(response.statusCode).toBe(206);
      expect(await sizeOf(response)).toBe(2);
      expect(seen.map((request) => request.url)).toEqual([door, content]);
      expect(seen[1]?.headers).toMatchObject({ range: 'bytes=2-3', 'x-runner-proxy': 'stream' });
      expect(seen[1]?.headers['x-runner-jwt']).not.toBe(seen[0]?.headers['x-runner-jwt']);
    });

    it.each<[string, (response: ServerResponse) => unknown, string]>([
      [
        'the door’s own refusal',
        (response) => refuse(response, { 'X-Console-Door': 'job-project' }),
        refusal,
      ],
      ['a 401 that is no problem document', (response) => response.writeHead(401).end('<html>'), '<html>'],
    ])('hands on %s whole, and does not ask again', async (_case, refused, body) => {
      answer = (_request, response) => refused(response);
      const got = await sendOnSocket(socket.path, {
        path: content,
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(got).toMatchObject({ status: 401, body });
      expect(seen).toHaveLength(1);
    });

    it.each<[string, string]>([
      ['never ends', '<html>'],
      ['is larger than a refusal', 'x'.repeat(65 * 1024)],
    ])('ends the call to the console when a 401 %s', async (_case, sent) => {
      const ended = new Promise<void>((resolve) => {
        answer = (_request, response) => {
          response.on('close', resolve);
          response.writeHead(401);
          response.write(sent);
        };
      });
      expect((await open()).statusCode).toBe(502);
      await ended;
      expect(seen).toHaveLength(1);
    });

    it('does not ask again once a file has begun', async () => {
      answer = (_request, response) => {
        response.writeHead(200, { 'Content-Length': 6 });
        response.write('abc', () => response.destroy());
      };
      await expect(sizeOf(await open())).rejects.toThrow(/aborted/);
      expect(seen).toHaveLength(1);
    });

    it.each([
      ['the runner path', () => false],
      ['an older console’s project path', (url: string | undefined) => url === door],
    ])('names a redirect on %s, without its target', async (_case, isOlder) => {
      answer = (request, response) =>
        isOlder(request.url)
          ? refuse(response)
          : response.writeHead(302, { Location: 'https://sign-in.example/?kid=hint' }).end();
      const got = await sendOnSocket(socket.path, {
        path: content,
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(got.status).toBe(502);
      expect(got.headers['location']).toBeUndefined();
      expect(got.body).toContain('proxy-console-redirected');
      expect(got.body).not.toContain('sign-in.example');
      expect(notices).toMatchObject([{ method: 'GET', pathClass: 'project', reason: 'console-redirected' }]);
    });
  });

  it('hands on one range and its answer', async () => {
    answer = (_request, response) =>
      response.writeHead(206, { 'Content-Range': 'bytes 2-3/6', 'Content-Length': 2 }).end('cd');
    const response = await open({ Range: 'bytes=2-3' });
    expect(response.statusCode).toBe(206);
    expect(response.headers['content-range']).toBe('bytes 2-3/6');
    expect(await sizeOf(response)).toBe(2);
    expect(seen[0]?.headers['range']).toBe('bytes=2-3');
  });

  it('hands on a refusal with its problem and Retry-After', async () => {
    answer = (_request, response) =>
      response
        .writeHead(503, { 'Content-Type': 'application/problem+json', 'Retry-After': '60' })
        .end('{"type":"attachments-budget"}');
    const refused = await sendOnSocket(socket.path, {
      path: content,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(refused).toMatchObject({ status: 503, body: '{"type":"attachments-budget"}' });
    expect(refused.headers['retry-after']).toBe('60');
  });

  it('tells the console nothing about streaming on any call it buffers', async () => {
    answer = (_request, response) => response.end('{}');
    for (const path of [content.replace('content', '%63ontent'), '/api/v1/projects/team-console/items']) {
      await sendOnSocket(socket.path, {
        path,
        headers: { Authorization: `Bearer ${token}`, 'X-Runner-Proxy': 'stream' },
      });
    }
    expect(seen).toHaveLength(2);
    for (const request of seen) {
      expect(request.headers).not.toHaveProperty('x-runner-proxy');
    }
  });

  it('gives no length for an answer that was compressed on the way', async () => {
    const packed = gzipSync('x'.repeat(1000));
    answer = (_request, response) =>
      response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': packed.length }).end(packed);
    const response = await open();
    expect(response.headers).not.toHaveProperty('content-length');
    expect(await sizeOf(response)).toBe(1000);
  });

  it('cuts the answer off when the console stops midway, so a part never looks whole', async () => {
    answer = (_request, response) => {
      response.writeHead(200, { 'Content-Length': 6 });
      response.write('abc');
    };
    await expect(sizeOf(await open())).rejects.toThrow(/aborted/);
    expect(String(errors[0])).toContain('stopped sending');
  });

  it('reports nothing when the job goes away midway', async () => {
    const ended = new Promise<void>((resolve) => {
      answer = (_request, response) => {
        response.on('close', resolve);
        response.write('abc');
      };
    });
    const response = await open();
    response.on('error', () => undefined);
    response.destroy();
    await ended;
    // The console sees the end first; a report would follow in the same turn of the socket's own streams.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(errors).toEqual([]);
  });

  it("leaves the file's time limit behind on a connection the job uses again", async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const get = async (path: string): Promise<{ status: number | undefined; reused: boolean }> => {
      const request = httpRequest({
        agent,
        socketPath: socket.path,
        path,
        headers: { Authorization: `Bearer ${token}` },
      });
      request.end();
      const [response] = (await once(request, 'response')) as [IncomingMessage];
      await sizeOf(response);
      return { status: response.statusCode, reused: request.reusedSocket };
    };
    answer = (request, response) => {
      // Twice the file's limit: any other call may take that long.
      setTimeout(() => response.end('{}'), request.url?.endsWith('/content') ? 0 : 300);
    };
    try {
      expect(await get(content)).toEqual({ status: 200, reused: false });
      expect(await get('/api/v1/projects/team-console/items')).toEqual({ status: 200, reused: true });
    } finally {
      agent.destroy();
    }
  });

  it('opens a few files at a time, refuses the next one, and takes it once one has ended', async () => {
    const pending: ServerResponse[] = [];
    answer = (_request, response) => {
      response.write('abc');
      pending.push(response);
    };
    const opened = await Promise.all(Array.from({ length: JOB_FILE_STREAMS_MAX }, () => open()));
    const refused = await sendOnSocket(socket.path, {
      path: content,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(refused.status).toBe(429);
    expect(refused.body).toContain('proxy-file-streams-limit');
    expect(refused.headers['retry-after']).toBe('1');
    expect(seen).toHaveLength(JOB_FILE_STREAMS_MAX);

    pending.shift()?.end();
    await sizeOf(opened[0] as IncomingMessage);
    const next = await open();
    expect(next.statusCode).toBe(200);
    for (const response of pending) {
      response.end();
    }
    await Promise.all([...opened.slice(1), next].map(sizeOf));
  });

  it('answers 502 when the console never answers', async () => {
    answer = () => undefined;
    expect((await open()).statusCode).toBe(502);
  });

  it('cuts off an answer larger than a file may be', async () => {
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    answer = (_request, response) => {
      response.on('error', () => undefined);
      const write = (): void => {
        while (!response.destroyed && response.write(chunk));
        if (!response.destroyed) {
          response.once('drain', write);
        }
      };
      write();
    };
    let size = 0;
    const response = await open();
    await expect(
      (async () => {
        for await (const part of response) {
          size += (part as Buffer).length;
        }
      })(),
    ).rejects.toThrow(/aborted/);
    expect(size).toBeLessThanOrEqual(ATTACHMENT_FILE_MAX_BYTES);
  }, 30_000);

  it.each([
    ['goes away', (response: IncomingMessage) => response.destroy()],
    ['stops reading', (response: IncomingMessage) => response.pause()],
  ])('ends the call to the console when the job %s', async (_what, act) => {
    const ended = new Promise<number>((resolve) => {
      answer = (_request, response) => {
        const chunk = Buffer.alloc(1024 * 1024);
        let written = 0;
        const write = (): void => {
          while (!response.destroyed && response.write(chunk)) {
            written += chunk.length;
          }
          response.once('drain', write);
        };
        response.on('error', () => undefined);
        response.on('close', () => resolve(written));
        write();
      };
    });
    const response = await open();
    response.on('error', () => undefined);
    act(response);
    // What was under way fits the buffers between the two; the file itself is never held.
    expect(await ended).toBeLessThan(32 * 1024 * 1024);
  });
});
