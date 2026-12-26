import { closeSync, openSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { isPushCommitSha } from '@shared/contracts';
import type { ExitStatus } from '../backends/backend';
import { GitError, runGit } from './git';

/**
 * A job's commits on their way into a repository of the runner's own (#1371; ADR 0008 "Amendment (#1371)"). A process
 * of the job's user writes a git bundle to a pipe; the runner never opens a path of the job's and never runs git in
 * its clone. What arrives is untrusted: the header is read here against a narrow grammar, the pack is capped, and git
 * checks every object before the repository keeps it.
 */

export interface HandOverLimits {
  /** Bytes of the pack. GitHub itself refuses a file over 100 MB. */
  readonly packBytes: number;
  readonly objects: number;
  /** For the bundle to arrive, and again for git to check it. */
  readonly timeMs: number;
}

export const HAND_OVER_LIMITS: HandOverLimits = {
  packBytes: 100 * 1024 * 1024,
  objects: 50_000,
  timeMs: 2 * 60_000,
};

export const HAND_OVER_REFUSALS = [
  'push-nothing-new',
  'push-commits-unreadable',
  'push-too-large',
  'push-timeout',
  'push-commits-refused',
] as const;
export type HandOverRefusal = (typeof HAND_OVER_REFUSALS)[number];

export class HandOverError extends Error {
  constructor(
    readonly reason: HandOverRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'HandOverError';
  }
}

/** The process that writes the bundle, as a backend starts it. */
export interface BundleSource {
  readonly stdout: Readable;
  readonly exited: Promise<ExitStatus>;
}

/** What the job's user runs: the commit its clone has checked out, without what `origin` already has. */
export const bundleArgsOf = (clone: string): readonly string[] => [
  '-C',
  clone,
  'bundle',
  'create',
  '--quiet',
  '-',
  'HEAD',
  '--not',
  '--remotes=origin',
];

const HEADER_MAX_BYTES = 256 * 1024;
const PACK_HEADER_BYTES = 12;
const SIGNATURE = '# v2 git bundle';
const PREREQUISITE = /^-[0-9a-f]{40}(?: .*)?$/;
const HEAD_LINE = /^([0-9a-f]{40}) HEAD$/;

const unreadable = (): HandOverError =>
  new HandOverError('push-commits-unreadable', 'the clone did not hand over its commits as a git bundle');

/** The commit a v2 bundle's header names. Prerequisites are not trusted: the object check finds a missing one. */
export function tipOfBundleHeader(header: string): string {
  const [signature, ...lines] = header.split('\n');
  const tips = lines.filter((line) => !PREREQUISITE.test(line));
  const tip = HEAD_LINE.exec(tips[0] ?? '')?.[1];
  if (signature === SIGNATURE && tips.length === 0) {
    // Git writes the header before it finds that there is nothing to bundle.
    throw new HandOverError('push-nothing-new', 'the clone handed over no commit that origin does not have');
  }
  if (signature !== SIGNATURE || tips.length !== 1 || !isPushCommitSha(tip)) {
    throw unreadable();
  }
  return tip;
}

/** Splits the stream at the header's end and writes the pack, counting both, to `packPath`. */
async function receive(source: Readable, packPath: string, limits: HandOverLimits): Promise<string> {
  const pack = await open(packPath, 'wx', 0o600);
  try {
    let head: Buffer | null = Buffer.alloc(0);
    let tip: string | null = null;
    let written = 0;
    for await (const chunk of source) {
      let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (head !== null) {
        head = Buffer.concat([head, bytes]);
        if (tip === null) {
          const end = head.indexOf('\n\n');
          if ((end === -1 ? head.length : end) > HEADER_MAX_BYTES) {
            throw unreadable();
          }
          if (end === -1) {
            continue;
          }
          tip = tipOfBundleHeader(head.subarray(0, end).toString('latin1'));
          head = head.subarray(end + 2);
        }
        if (head.length < PACK_HEADER_BYTES) {
          continue;
        }
        if (head.toString('latin1', 0, 4) !== 'PACK') {
          throw unreadable();
        }
        if (head.readUInt32BE(8) > limits.objects) {
          throw new HandOverError(
            'push-too-large',
            `the new commits hold more than ${String(limits.objects)} objects`,
          );
        }
        bytes = head;
        head = null;
      }
      written += bytes.length;
      if (written > limits.packBytes) {
        throw new HandOverError(
          'push-too-large',
          `the new commits are larger than ${String(limits.packBytes)} bytes`,
        );
      }
      await pack.writeFile(bytes);
    }
    if (tip === null || head !== null) {
      throw unreadable();
    }
    return tip;
  } finally {
    await pack.close();
  }
}

/**
 * Reads the bundle into `packPath` and returns the commit it names. The time limit covers a writer that stalls; it is
 * a process of the job's user, so it is left to the job's own end, never waited for past the limit.
 */
export async function receiveBundle(
  source: BundleSource,
  packPath: string,
  limits: HandOverLimits,
  signal?: AbortSignal,
): Promise<string> {
  let settle = (): void => undefined;
  const ended = new Promise<never>((_resolve, reject) => {
    const expired = (): void =>
      reject(new HandOverError('push-timeout', 'the clone took too long to hand over its commits'));
    const timer = setTimeout(expired, limits.timeMs);
    signal?.addEventListener('abort', expired, { once: true });
    if (signal?.aborted === true) {
      expired();
    }
    settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', expired);
    };
  });
  const received = (async (): Promise<string> => {
    const tip = await receive(source.stdout, packPath, limits);
    const { exitCode } = await source.exited;
    if (exitCode !== 0) {
      throw unreadable();
    }
    return tip;
  })();
  try {
    return await Promise.race([received, ended]);
  } finally {
    settle();
    // A writer still running gets a closed pipe; the read that this ends has already lost the race.
    source.stdout.destroy();
    received.catch(() => undefined);
  }
}

/**
 * A fresh bare repository at `repository` holding the pack's objects, with the project's mirror as its object store for
 * everything older. `index-pack --strict` refuses a broken object and one whose links are in neither place, whatever
 * the git version (a fetch from a bundle checks objects only in newer ones).
 */
export async function repositoryOfPack(
  {
    repository,
    packPath,
    mirror,
    tip,
  }: {
    readonly repository: string;
    readonly packPath: string;
    readonly mirror: string;
    readonly tip: string;
  },
  env: Readonly<Record<string, string>>,
  limits: HandOverLimits,
  signal?: AbortSignal,
): Promise<void> {
  await runGit(['init', '--bare', '--quiet', '--template=', '--object-format=sha1', repository], env, {
    signal,
  });
  await writeFile(join(repository, 'objects', 'info', 'alternates'), `${join(mirror, 'objects')}\n`);
  const pack = openSync(packPath, 'r');
  try {
    await runGit(
      [
        '--git-dir',
        repository,
        'index-pack',
        '--stdin',
        '--fix-thin',
        '--strict',
        `--max-input-size=${String(limits.packBytes)}`,
      ],
      env,
      { stdin: pack, signal, timeoutMs: limits.timeMs },
    );
    const type = await runGit(['--git-dir', repository, 'cat-file', '-t', tip], env, { signal });
    if (type.trim() !== 'commit') {
      throw unreadable();
    }
  } catch (error: unknown) {
    if (error instanceof GitError) {
      throw new HandOverError('push-commits-refused', 'git refused the objects of the new commits');
    }
    throw error;
  } finally {
    closeSync(pack);
  }
}
