import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hasRealClaude,
  runScriptedCall,
  SETTINGS,
  type BashOutcome,
  type ToolCall,
} from '../testing/cli-standin';
import { claudeLaunchArgv } from './launch-argv';
import { listedLaunchOf } from './listed-launch';
import { kindLaunchOf, ORCHESTRATE_LAUNCH, toolControlsOf } from './prompts';

/**
 * The launch prepared for `orchestrate` jobs (#1567). The runner still refuses the kind; these specs hold the list to
 * what it says. The second half runs the job's own argv through the real CLI (`cli-standin.ts`).
 */

const TREE = 'a'.repeat(40);
const IN_CLONE = '.claude/product-team/scripts';

describe('the orchestrate launch', () => {
  const controls = toolControlsOf(ORCHESTRATE_LAUNCH, {
    pluginRoot: `/r/plugin/${TREE}`,
    tempFolder: '/r/jobs/J/tmp',
  });

  it('is prepared and not switched on: the runner refuses the kind', () => {
    expect(kindLaunchOf('orchestrate').commands).toBe('not-enabled');
    expect(() => listedLaunchOf('orchestrate')).toThrow('not enabled in this runner release');
  });

  it('has Bash and Read, no path rule, no subagent and no operator variables', () => {
    const argv = claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', ...controls });
    expect(argv[argv.indexOf('--tools') + 1]).toBe('Bash,Read');
    const rules = argv.slice(argv.indexOf('--allowedTools') + 1, argv.indexOf('--settings'));
    expect(rules.filter((rule) => !rule.startsWith('Bash('))).toEqual([]);
    expect(controls.disallowedTools).toEqual(['Agent', 'Task', 'WebFetch', 'WebSearch']);
    expect(ORCHESTRATE_LAUNCH.takesPassthrough).toBeUndefined();
  });

  it("runs the scripts of the runner's plugin copy and no other program", () => {
    for (const { command } of controls.allowedCommands) {
      expect(command).toMatch(/^\/r\/plugin\/a{40}\/scripts\/(backlog|pr) /);
    }
  });
});

describe('the vendored orchestrate skill and the list', () => {
  const skill = readFileSync(
    new URL('../../../../.claude/skills/orchestrate/SKILL.md', import.meta.url),
    'utf8',
  );
  const named = (/\n {2}```\n([\s\S]*?)\n {2}```/.exec(skill)?.[1] ?? '')
    .split('\n')
    .map((line) => line.trim());
  const scripts: Readonly<Record<string, string>> = { B: `${IN_CLONE}/backlog`, PR: `${IN_CLONE}/pr` };
  const isListed = (line: string): boolean => {
    const command = line.replace(/^(B|PR) /, (_all, name: string) => `${scripts[name] ?? name} `);
    return ORCHESTRATE_LAUNCH.commands.some((allowed) =>
      allowed.anyArguments === true
        ? `${command} `.startsWith(`${allowed.command} `)
        : command === allowed.command,
    );
  };

  // A plugin update that changes this list changes what a step can do with its skill: judge it before enabling the kind.
  it('differ only in what comes with its own route', () => {
    expect(named.length).toBeGreaterThan(15);
    expect(named.filter((line) => !isListed(line))).toEqual([
      'PR list --base <base>',
      'PR view <pr>',
      'PR checks <pr>',
      'PR gate <pr>',
      'PR reviews <pr>',
      'PR follow-ups <pr>',
      'PR merge <pr> --method squash --delete-branch',
    ]);
  });
});

describe.skipIf(!hasRealClaude())('an orchestrate job with the real CLI', () => {
  let root: string;
  let pluginRoot: string;
  let run: (call: ToolCall) => Promise<BashOutcome>;
  const bash = (command: string): Promise<BashOutcome> =>
    run({
      name: 'Bash',
      input: { command: command.replaceAll(IN_CLONE, `${pluginRoot}/scripts`), description: 'x' },
    });

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tcr-orchestrate-')));
    pluginRoot = join(root, 'plugin', TREE);
    const argv = claudeLaunchArgv({
      prompt: 'go',
      model: 'claude-haiku-4-5',
      settingsPath: SETTINGS,
      maxTurns: 3,
      ...toolControlsOf(ORCHESTRATE_LAUNCH, { pluginRoot, tempFolder: join(root, 'tmp') }),
    });
    const scripts = [`${pluginRoot}/scripts/backlog`, `${pluginRoot}/scripts/pr`, `${IN_CLONE}/backlog`];
    run = (call) => runScriptedCall({ argv, call, scripts, root });
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each([
    'backlog job',
    'backlog next',
    'backlog marker',
    'backlog children',
    'backlog children --previous',
    'backlog list --status qa',
    'backlog show 7',
    "backlog move 7 in-progress --reason 'CI red: lint'",
    'backlog label 7 +qa:changes-requested',
    'backlog label 7 -qa:changes-requested',
    'backlog link 7 --blocked-by TC-41',
    "backlog create --kind bug --severity P2 --title 'A title' --label security --body-file - <<'M1'\ntext\nM1",
    'backlog dispatch 7 --role dev --base dev --branch-prefix feature --pr 9',
    'pr request-reviews 9 --roles qa,reviewer',
  ])(
    'runs %j',
    async (command) => {
      const outcome = await bash(`${IN_CLONE}/${command}`);
      expect(outcome.runs, outcome.result).toBe(1);
    },
    90_000,
  );

  it.each([
    `${IN_CLONE}/backlog comment 7 --body-file -`,
    `${IN_CLONE}/backlog decide 7`,
    `${IN_CLONE}/backlog ask 7`,
    `${IN_CLONE}/pr merge 9 --method squash --delete-branch`,
    `${IN_CLONE}/pr merge 9 --ci-only`,
    `${IN_CLONE}/pr review 9`,
    `${IN_CLONE}/pr gate 9`,
    `${IN_CLONE}/pr push`,
    `${IN_CLONE}/pr commit -m x`,
    `${IN_CLONE}/pr create`,
    `${IN_CLONE}/backlog job && ${IN_CLONE}/pr merge 9`,
    `${IN_CLONE}/backlog create --title x <<'M1'\ntext\nM1\n${IN_CLONE}/pr merge 9`,
  ])(
    'refuses %j',
    async (command) => {
      const outcome = await bash(command);
      expect(outcome.runs, outcome.result).toBe(0);
    },
    90_000,
  );

  it("refuses the clone's own copy of a script", async () => {
    const outcome = await run({
      name: 'Bash',
      input: { command: `${IN_CLONE}/backlog job`, description: 'x' },
    });
    expect(outcome.runs, outcome.result).toBe(0);
  }, 90_000);

  it.each<ToolCall>([
    { name: 'Write', input: { file_path: 'new.txt', content: 'x' } },
    { name: 'Bash', input: { command: 'echo x > new.txt', description: 'x' } },
    { name: 'Bash', input: { command: 'touch new.txt', description: 'x' } },
    { name: 'Bash', input: { command: 'git commit --allow-empty -m x', description: 'x' } },
    { name: 'Bash', input: { command: 'npm ci', description: 'x' } },
    { name: 'Bash', input: { command: 'npx --no-install nx test runner', description: 'x' } },
  ])(
    'writes no file and runs no code by %j',
    async (call) => {
      // The stub files first appear with the first call.
      await run({ name: 'Read', input: { file_path: join(root, 'clone', 'notes.md') } });
      const before = await readdir(join(root, 'clone'));
      const { result } = await run(call);
      expect(result).toMatch(/denied|permission|no such tool/i);
      expect(await readdir(join(root, 'clone'))).toEqual(before);
    },
    90_000,
  );
});
