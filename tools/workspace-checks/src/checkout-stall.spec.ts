import { workspaceRoot } from '@nx/devkit';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * A `git fetch` inside actions/checkout that hangs must not use up the job's time (#1716): git gives a transfer up
 * once it stood still for a minute, and the action tries again.
 */

interface Workflow {
  readonly on?: unknown;
  readonly env?: Readonly<Record<string, unknown>>;
}

const directory = join(workspaceRoot, '.github/workflows');

/** `on` is a name, a list of names or a map keyed by name. */
function runsOnPullRequests(on: unknown): boolean {
  if (typeof on === 'string') {
    return on === 'pull_request';
  }
  if (Array.isArray(on)) {
    return on.includes('pull_request');
  }
  return typeof on === 'object' && on !== null && 'pull_request' in on;
}

const checkingOut = readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(join(directory, name), 'utf8') }))
  .filter(({ text }) => /uses:\s*actions\/checkout@/.test(text))
  .map(({ name, text }) => ({ name, workflow: parse(text) as Workflow }))
  .filter(({ workflow }) => runsOnPullRequests(workflow.on));

describe('a checkout on a pull request', () => {
  it('is looked for in the workflows known to have one', () => {
    expect(checkingOut.map(({ name }) => name)).toEqual(expect.arrayContaining(['ci.yml', 'security.yml']));
  });

  it.each(checkingOut)('is given up after a silent minute in $name', ({ workflow }) => {
    // 1 byte/s, not more: a full-history checkout gets only keep-alive bytes while GitHub prepares the pack.
    expect(workflow.env).toMatchObject({ GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '60' });
  });
});
