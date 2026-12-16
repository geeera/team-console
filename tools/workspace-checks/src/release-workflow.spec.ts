import { workspaceRoot } from '@nx/devkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * `release-runner.yml` (#572; SECURITY follow-ups on #603, #604): the `release` environment gates every job, not only
 * the build, and a job that runs third-party install scripts can reach no publishing credential — `build` holds only
 * `contents: read`, and `image`'s Docker build (which runs the Dockerfile's `npm ci`) is handed no secret or agent.
 */

interface Step {
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
}

interface Job {
  readonly environment?: unknown;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly steps?: readonly Step[];
}

function readJobs(): Readonly<Record<string, Job>> {
  const workflow: unknown = parse(
    readFileSync(join(workspaceRoot, '.github/workflows/release-runner.yml'), 'utf8'),
  );
  if (typeof workflow !== 'object' || workflow === null || !('jobs' in workflow)) {
    throw new Error('release-runner.yml has no jobs');
  }
  return workflow.jobs as Readonly<Record<string, Job>>;
}

const jobs = readJobs();

describe('release-runner.yml', () => {
  it.each(Object.keys(jobs))('runs %s in the release environment', (name) => {
    expect(jobs[name]?.environment).toBe('release');
  });

  it('gives a job that runs npm ci on the runner nothing but contents: read', () => {
    const installers = Object.entries(jobs).filter(([, job]) =>
      (job.steps ?? []).some((step) => /\bnpm (ci|install)\b/.test(step.run ?? '')),
    );
    expect(installers.map(([name]) => name)).toEqual(['build']);
    for (const [, job] of installers) {
      expect(job.permissions).toEqual({ contents: 'read' });
    }
  });

  // #1468: the QEMU and buildx actions default to floating Docker Hub tags; the image job names them pinned, through
  // the mirror, and the privileged binfmt image is never taken from the Actions cache instead.
  it.each([
    ['docker/setup-qemu-action@', (step: Step) => step.with?.['image']],
    [
      'docker/setup-buildx-action@',
      (step: Step) => /^image=(.*)$/.exec(String(step.with?.['driver-opts']))?.[1],
    ],
  ])('pins the image %s pulls by version and digest, through the mirror', (action, imageOf) => {
    const steps = Object.values(jobs).flatMap((job) =>
      (job.steps ?? []).filter((step) => step.uses?.startsWith(action) === true),
    );
    expect(steps).toHaveLength(1);
    expect(imageOf(steps[0] as Step)).toMatch(
      /^mirror\.gcr\.io\/[a-z0-9-]+\/[a-z0-9-]+:[a-z-]*v?[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$/,
    );
  });

  it('never runs the privileged binfmt image from the Actions cache', () => {
    const qemu = Object.values(jobs).flatMap((job) =>
      (job.steps ?? []).filter((step) => step.uses?.startsWith('docker/setup-qemu-action@') === true),
    );
    expect(qemu.map((step) => step.with?.['cache-image'])).toEqual([false]);
  });

  it('hands the image build no secret, ssh agent or token', () => {
    const builds = Object.values(jobs).flatMap((job) =>
      (job.steps ?? []).filter((step) => step.uses?.startsWith('docker/build-push-action@') === true),
    );
    expect(builds).toHaveLength(1);
    const inputs = builds[0]?.with ?? {};
    for (const input of ['secrets', 'secret-files', 'secret-envs', 'ssh', 'github-token']) {
      expect(inputs).not.toHaveProperty(input);
    }
    expect(JSON.stringify(inputs)).not.toMatch(/github\.token|secrets\./);
  });
});
