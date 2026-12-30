import { JOB_KINDS } from '@shared/contracts';
import { kindLaunchOf, ORCHESTRATE_LAUNCH, TASK_LAUNCH } from './prompts';

/**
 * A job never fetches (#1695): the runner brings the whole repository before the job starts, and a job has no
 * credential for a private one. The specs hold the command lists to it. What a plugin script or the repository's own
 * code starts is not in a list; there it is the missing credential that holds.
 */

/** Git commands that stay in the clone whatever arguments they get. A new one is added here on purpose. */
const LOCAL_GIT: readonly string[] = ['switch', 'merge', 'add', 'rm', 'mv'];

const launches = [
  ...JOB_KINDS.map((kind) => [kind, kindLaunchOf(kind)] as const),
  ['task (prepared)', TASK_LAUNCH] as const,
  ['orchestrate (prepared)', ORCHESTRATE_LAUNCH] as const,
];
const listed = launches.flatMap(([kind, { commands }]) =>
  typeof commands === 'string' ? [] : commands.map(({ command }) => [kind, command] as const),
);

describe('the commands a job may run reach no remote (#1695)', () => {
  it('covers the kinds with a list, the prepared ones included', () => {
    expect([...new Set(listed.map(([kind]) => kind))]).toEqual(
      expect.arrayContaining(['chat', 'task (prepared)', 'orchestrate (prepared)']),
    );
  });

  it.each(listed)('%s: %s', (_kind, command) => {
    const [program = '', subcommand = ''] = command.split(' ');
    expect(['gh', 'curl', 'wget', 'ssh', 'scp']).not.toContain(program);
    if (program === 'git') {
      expect(LOCAL_GIT).toContain(subcommand);
    }
  });
});
