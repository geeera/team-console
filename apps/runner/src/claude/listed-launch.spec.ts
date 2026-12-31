import { JOB_KINDS } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';
import { claudeLaunchArgv } from './launch-argv';
import { listedLaunchOf } from './listed-launch';
import { kindLaunchOf, toolControlsOf } from './prompts';

/**
 * Which kinds the runner launches (#1567): only a kind with a command list. Every other kind is refused with
 * `kind-not-run` and a message that says whether it waits for a later release or is never run.
 */

const PATHS = { pluginRoot: '/r/plugin/t', tempFolder: '/r/jobs/J/tmp' };
const NOT_ENABLED = ['orchestrate', 'review', 'task', 'design-revision'];
const NOT_SUPPORTED = ['slot-pm', 'slot-dev', 'slot-qa', 'burn', 'kickoff', 'audit', 'import', 'digest'];

const refusalOf = (kind: string): LaunchRefusal => {
  try {
    listedLaunchOf(kind);
  } catch (error: unknown) {
    if (error instanceof LaunchRefusal) {
      return error;
    }
    throw error;
  }
  throw new Error(`expected ${kind} to be refused`);
};

describe('listedLaunchOf', () => {
  it('launches chat alone', () => {
    expect(JOB_KINDS.filter((kind) => typeof kindLaunchOf(kind).commands !== 'string')).toEqual(['chat']);
    expect(listedLaunchOf('chat').skill).toBe('pm-chat');
  });

  it('covers every kind of the contract with exactly one of the three answers', () => {
    expect([...NOT_ENABLED, ...NOT_SUPPORTED, 'chat'].sort()).toEqual([...JOB_KINDS].sort());
  });

  it.each(NOT_ENABLED)('refuses %s as not enabled in this runner release', (kind) => {
    const refusal = refusalOf(kind);
    expect(refusal.reason).toBe('kind-not-run');
    expect(refusal.message).toBe(
      `the runner does not run ${kind} jobs: the kind is not enabled in this runner release`,
    );
  });

  it.each(NOT_SUPPORTED)('refuses %s as not supported', (kind) => {
    const refusal = refusalOf(kind);
    expect(refusal.reason).toBe('kind-not-run');
    expect(refusal.message).toBe(`the runner does not run ${kind} jobs: the kind is not supported`);
  });

  it('still refuses a kind the release does not know as kind-unknown', () => {
    expect(refusalOf('deploy').reason).toBe('kind-unknown');
  });

  it('gives no kind it launches other tools, an edit glob, the plugin copy or a plugin minimum', () => {
    for (const kind of JOB_KINDS.filter((name) => typeof kindLaunchOf(name).commands !== 'string')) {
      const { tools, edits, runsPluginCopy, minPlugin } = kindLaunchOf(kind);
      expect({ kind, set: [tools, edits, runsPluginCopy, minPlugin] }).toEqual({
        kind,
        set: [undefined, undefined, undefined, undefined],
      });
    }
  });

  it('opens attached files for chat alone of the kinds it launches, and keeps what that session writes private', () => {
    const launched = JOB_KINDS.map((kind) => ({ kind, launch: kindLaunchOf(kind) })).filter(
      ({ launch }) => typeof launch.commands !== 'string',
    );
    expect(launched.filter(({ launch }) => launch.opensJobFiles === true).map(({ kind }) => kind)).toEqual([
      'chat',
    ]);
    expect(launched.filter(({ launch }) => launch.keepsTextPrivate === true).map(({ kind }) => kind)).toEqual(
      ['chat'],
    );
  });

  it('gives chat alone the operator passthrough', () => {
    expect(JOB_KINDS.filter((kind) => kindLaunchOf(kind).takesPassthrough !== undefined)).toEqual(['chat']);
  });
});

describe('the chat launch (#1553, #1555)', () => {
  it('is this argv byte for byte', () => {
    const argv = claudeLaunchArgv({
      prompt: 'P',
      model: 'claude-sonnet-5',
      settingsPath: '/r/managed-settings.json',
      maxTurns: 40,
      ...toolControlsOf(listedLaunchOf('chat'), PATHS),
    });
    expect(argv).toEqual([
      '-p',
      'P',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'claude-sonnet-5',
      '--max-turns',
      '40',
      '--disallowedTools',
      'Agent',
      'Task',
      'WebFetch',
      'WebSearch',
      '--tools',
      'Bash,Read',
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      'Read(//r/jobs/J/tmp/tc-files/**)',
      'Bash(.claude/product-team/scripts/chat unanswered)',
      'Bash(.claude/product-team/scripts/chat thread:*)',
      'Bash(.claude/product-team/scripts/chat progress)',
      'Bash(.claude/product-team/scripts/chat reply --body-file -)',
      'Bash(.claude/product-team/scripts/chat act --body-file -)',
      'Bash(.claude/product-team/scripts/chat files:*)',
      'Bash(.claude/product-team/scripts/backlog show:*)',
      'Bash(.claude/product-team/scripts/backlog list:*)',
      '--settings',
      '/r/managed-settings.json',
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
    ]);
  });
});
