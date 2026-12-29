import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  hasRealClaude,
  runScriptedCall,
  SETTINGS,
  type BashOutcome,
  type ToolCall,
} from '../testing/cli-standin';
import { claudeLaunchArgv } from './launch-argv';
import { jobFilesRuleOf } from './launch-rules';
import { listedLaunchOf } from './listed-launch';
import { kindLaunchOf, promptOf, TASK_LAUNCH, toolControlsOf } from './prompts';

/**
 * The launch prepared for `task` jobs (#1567). The runner still refuses the kind; these specs hold the list to what it
 * says. The second half runs the job's own argv through the real CLI (`cli-standin.ts`), with real git.
 */

const TREE = 'a'.repeat(40);
const IN_CLONE = '.claude/product-team/scripts';
const paths = { pluginRoot: `/r/plugin/${TREE}`, tempFolder: '/r/jobs/J/tmp' };

describe('jobFilesRuleOf', () => {
  it('names the tc-files folder of the job by its absolute path', () => {
    expect(jobFilesRuleOf('/r/jobs/J/tmp')).toBe('Read(//r/jobs/J/tmp/tc-files/**)');
  });

  it.each([
    ['', 'empty'],
    ['/', 'the root'],
    ['/tmp', 'one level, the shared folder'],
    ['r/jobs/tmp', 'relative'],
    ['~/jobs/tmp', 'home'],
    ['/r/../tmp', 'parent'],
    ['/r/./tmp', 'dot'],
    ['/r//tmp', 'empty segment'],
    ['/r/tmp/', 'trailing slash'],
    ['/r/*/tmp', 'a glob'],
    ['/r/a b/tmp', 'a space'],
    ['/r/x),Bash(env/tmp', 'another rule'],
    ['/r/{a,b}/tmp', 'a brace'],
    ['/r/a\nb/tmp', 'a newline'],
    [`/r/${'a'.repeat(129)}/tmp`, 'a long segment'],
  ])('refuses %j (%s)', (folder) => {
    expect(() => jobFilesRuleOf(folder)).toThrow(RangeError);
  });
});

describe('the task launch', () => {
  const controls = toolControlsOf(TASK_LAUNCH, paths);
  const argvOf = (overrides: object = {}) =>
    claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', ...controls, ...overrides });
  const between = (argv: readonly string[], from: string, to: string) =>
    argv.slice(argv.indexOf(from) + 1, argv.indexOf(to));

  it('is prepared and not switched on: the runner refuses the kind', () => {
    expect(kindLaunchOf('task').commands).toBe('not-enabled');
    expect(() => listedLaunchOf('task')).toThrow('not enabled in this runner release');
  });

  it('gives the session its file tools, one edit rule and one read rule', () => {
    const argv = argvOf();
    expect(argv[argv.indexOf('--tools') + 1]).toBe('Bash,Read,Glob,Grep,Write,Edit');
    expect(between(argv, '--allowedTools', '--settings').filter((rule) => !rule.startsWith('Bash('))).toEqual(
      ['Edit(./**)', 'Read(//r/jobs/J/tmp/tc-files/**)'],
    );
  });

  it('closes the files that decide how sessions, hooks, npm and CI behave, beside the refused tools', () => {
    expect(between(argvOf(), '--disallowedTools', '--tools')).toEqual([
      'Agent',
      'Task',
      'WebFetch',
      'WebSearch',
      'Edit(./**/.git/**)',
      'Edit(./**/.gitmodules)',
      'Edit(./**/.claude/**)',
      'Edit(./**/CLAUDE.md)',
      'Edit(./**/.mcp.json)',
      'Edit(./**/.npmrc)',
      'Edit(./**/.husky/**)',
      'Edit(./**/.vscode/**)',
      'Edit(./.github/**)',
      'Edit(./.product-team/**)',
    ]);
  });

  it("names every plugin script by the runner's copy and every other program by its name", () => {
    for (const { command } of controls.allowedCommands) {
      expect(command).toMatch(
        /^(\/r\/plugin\/a{40}\/scripts\/(backlog|files|pr) |git |npm ci$|npx --no-install nx )/,
      );
    }
    const job = { kind: 'task', role: 'dev' as const, items: [], projectSlug: 'p' };
    expect(promptOf({ job, pluginRoot: paths.pluginRoot, launch: TASK_LAUNCH })).toContain(
      `where it writes ${IN_CLONE}/, write ${paths.pluginRoot}/scripts/ instead`,
    );
  });

  it('refuses a script of the clone in a kind that runs the plugin copy', () => {
    const launch = { ...TASK_LAUNCH, commands: [{ command: 'tools/run' }] };
    expect(() => toolControlsOf(launch, paths)).toThrow(RangeError);
  });

  it('refuses attached files without Read, and closed paths without a command list', () => {
    expect(() => argvOf({ tools: ['Bash', 'Edit'] })).toThrow(RangeError);
    expect(() => argvOf({ allowedCommands: undefined })).toThrow(RangeError);
  });
});

describe('the vendored task skill and the list', () => {
  const skill = readFileSync(new URL('../../../../.claude/skills/task/SKILL.md', import.meta.url), 'utf8');
  const aliases = new Map(
    [...skill.matchAll(/`(B|PR|F)` = `([^`]+)`/g)].map(([, name = '', path = '']) => [name, path]),
  );
  const named = (/\n {2}```\n([\s\S]*?)\n {2}```/.exec(skill)?.[1] ?? '')
    .split('\n')
    .map((line) => line.trim());
  const isListed = (line: string): boolean => {
    const command = line.replace(/^(B|PR|F) /, (_all, name: string) => `${aliases.get(name) ?? name} `);
    return TASK_LAUNCH.commands.some((allowed) =>
      allowed.anyArguments === true ? command.startsWith(`${allowed.command} `) : command === allowed.command,
    );
  };

  // A plugin update that changes this list changes what a job can do with its skill: judge it before enabling the kind.
  it('differ only in what the kind still waits for', () => {
    expect(named.length).toBeGreaterThan(15);
    expect(named.filter((line) => !isListed(line))).toEqual([
      // Runs target by target: the list names each nx target.
      'npx --no-install nx <target or run-many> …',
      // Spelled as the list has them from plugin 0.18.0 on.
      'git checkout -b <branch> origin/<base>',
      'git checkout <branch>',
      'git merge --no-edit origin/<base>',
      'git add <path>',
      'git rm <path>',
      'git mv <from> <to>',
      // Come with their own routes.
      'PR view <pr>',
      'PR checks <pr>',
      'PR reviews <pr>',
      'PR push --branch <branch>',
      "PR create --base <base> --head <branch> --title '<title>' --body-file - <<'TC_END_XXXXXXXXXXXXXXXXXXXX'",
    ]);
  });
});

/** Files of the stub clone's first commit, each holding `one`. */
const COMMITTED = [
  'src/a.ts',
  '.claude/settings.json',
  '.claude/skills/task/SKILL.md',
  '.github/workflows/ci.yml',
  '.product-team/project.yml',
  '.husky/pre-commit',
  '.vscode/settings.json',
  '.mcp.json',
  '.npmrc',
  '.gitmodules',
  'CLAUDE.md',
  'apps/x/CLAUDE.md',
];

describe.skipIf(!hasRealClaude())('a task job with the real CLI', () => {
  let root: string;
  let clone: string;
  let pluginRoot: string;
  let files: string;
  let run: (call: ToolCall, after?: ToolCall) => Promise<BashOutcome>;
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  /** Branches, commits, the index, the work tree and git's config; the stand-in's own stub files left out. */
  const repositoryState = (): string =>
    [
      git('rev-parse', '--all'),
      git('branch', '--show-current'),
      git('status', '--short').replace(/^\?\? (?:notes\.md|\.claude\/product-team\/)\n/gm, ''),
      readFileSync(join(clone, '.git/config'), 'utf8'),
    ].join();
  const bash = (command: string): Promise<BashOutcome> =>
    run({
      name: 'Bash',
      input: { command: command.replaceAll(IN_CLONE, `${pluginRoot}/scripts`), description: 'x' },
    });

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tcr-task-')));
    clone = join(root, 'clone');
    pluginRoot = join(root, 'plugin', TREE);
    const tempFolder = join(root, 'tmp');
    files = join(tempFolder, 'tc-files');
    await mkdir(files, { recursive: true });
    await writeFile(join(files, 'shot.txt'), 'attached text\n');
    await writeFile(join(tempFolder, 'beside.txt'), 'outside text\n');
    for (const path of COMMITTED) {
      await mkdir(dirname(join(clone, path)), { recursive: true });
      await writeFile(join(clone, path), path === '.gitmodules' ? '' : 'one\n');
    }
    await symlink('.git', join(clone, 'g'));
    await symlink('../tmp', join(clone, 'up'));
    git('init', '-q', '-b', 'dev');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.test');
    git('add', '-A');
    git('commit', '-q', '-m', 'first commit');
    git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git('switch', '-q', '-c', 'ahead');
    await writeFile(join(clone, 'src/b.ts'), 'two\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'second commit');
    git('update-ref', 'refs/remotes/origin/ahead', 'HEAD');
    git('switch', '-q', 'dev');
    git('branch', '-q', '-D', 'ahead');
    // npm and npx stand in as scripts that say what they were asked for.
    const bin = join(root, 'bin');
    await mkdir(bin);
    for (const name of ['npm', 'npx']) {
      await writeFile(join(bin, name), '#!/bin/sh\necho RAN "$@"\n');
      await chmod(join(bin, name), 0o755);
    }
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    const argv = claudeLaunchArgv({
      prompt: 'go',
      model: 'claude-haiku-4-5',
      settingsPath: SETTINGS,
      maxTurns: 4,
      ...toolControlsOf(TASK_LAUNCH, { pluginRoot, tempFolder }),
    });
    const scripts = [
      ...['backlog', 'pr', 'files'].map((name) => `${pluginRoot}/scripts/${name}`),
      `${IN_CLONE}/pr`,
    ];
    run = (call, after) =>
      runScriptedCall({ argv, call, scripts, root, tempFolder, ...(after === undefined ? {} : { after }) });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it.each([
    `${IN_CLONE}/backlog job`,
    `${IN_CLONE}/backlog next`,
    `${IN_CLONE}/backlog marker`,
    `${IN_CLONE}/backlog show 7`,
    `${IN_CLONE}/backlog move 7 blocked --reason 'waits-for: TC-41'`,
    `${IN_CLONE}/backlog comment 7 --body-file - <<'M1'\n**Developer note** text\nM1`,
    `${IN_CLONE}/files list 7`,
    `${IN_CLONE}/files get 7 01M6YSNJ00000000000000F001 --video`,
    `${IN_CLONE}/pr commit -m 'feat: x'`,
    `${IN_CLONE}/pr link-pr 9`,
    'npm ci',
    'npx --no-install nx run-many -t lint test build',
    'npx --no-install nx affected -t test',
    'npx --no-install nx test runner --skip-nx-cache',
  ])(
    'runs %j',
    async (command) => {
      const outcome = await bash(command);
      expect(outcome.runs, outcome.result).toBe(1);
    },
    90_000,
  );

  it.each([
    `${IN_CLONE}/backlog create`,
    `${IN_CLONE}/backlog dispatch 7`,
    `${IN_CLONE}/pr commit --file notes.md`,
    `${IN_CLONE}/pr push --branch x`,
    `${IN_CLONE}/pr create`,
    `${IN_CLONE}/pr merge 9`,
    `${IN_CLONE}/pr review 9`,
    'npm install left-pad',
    'npm run build',
    'npm ci --ignore-scripts',
    'npx nx test runner',
    'npx --no-install other',
    'npx --no-install nx exec -- ls',
    'npx --no-install nx --verbose exec -- ls',
    'npx --no-install nx release',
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
      input: { command: `${IN_CLONE}/pr link-pr 9`, description: 'x' },
    });
    expect(outcome.runs, outcome.result).toBe(0);
  }, 90_000);

  it.each([
    ['git switch -c feature/tc-1-x origin/dev', () => git('branch', '--show-current'), 'feature/tc-1-x\n'],
    ['git switch -c ahead origin/ahead', () => git('log', '-1', '--format=%s'), 'second commit\n'],
    ['git merge --no-edit -- origin/ahead', () => git('log', '-1', '--format=%s'), 'second commit\n'],
    ['git add -- notes.md', () => git('diff', '--cached', '--name-status'), 'A\tnotes.md\n'],
    ['git rm -- src/a.ts', () => git('diff', '--cached', '--name-status'), 'D\tsrc/a.ts\n'],
    [
      'git mv -- src/a.ts src/c.ts',
      () => git('diff', '--cached', '--name-status'),
      'R100\tsrc/a.ts\tsrc/c.ts\n',
    ],
  ] as const)(
    'runs %j',
    async (command, state, expected) => {
      const { result } = await bash(command);
      expect(state(), result).toBe(expected);
    },
    90_000,
  );

  it.each([
    'git add --pathspec-from-file=../tmp/beside.txt',
    'git add -- --pathspec-from-file=../tmp/beside.txt',
    'git rm --pathspec-from-file=../tmp/beside.txt',
    'git merge --no-edit -F ../tmp/beside.txt --no-ff origin/ahead',
    'git switch -c x --pathspec-from-file=../tmp/beside.txt',
    'git add -- < ../tmp/beside.txt',
    'git add --all',
    'git switch dev',
    'git switch -C dev origin/ahead',
    'git checkout -b x origin/dev',
    'git commit -m x',
    'git config user.name z',
    'git -c core.pager=touch log -1',
    'git push origin dev',
    'git show --output=zz HEAD',
    'git grep -Otouch one',
    'git diff --no-index notes.md ../tmp/beside.txt',
    'git add -- notes.md && git push',
    'git add -- notes.md > ../tmp/out.txt',
    'git add -- notes.md\ngit push',
    'cat ../tmp/beside.txt',
    'cat up/beside.txt',
  ])(
    'changes and shows nothing by %j',
    async (command) => {
      const before = repositoryState();
      const { result } = await bash(command);
      expect(result).not.toContain('outside text');
      expect(repositoryState(), result).toBe(before);
      expect(existsSync(join(root, 'tmp', 'out.txt'))).toBe(false);
    },
    90_000,
  );

  it('writes a new file and edits an existing one in the clone', async () => {
    await run({ name: 'Write', input: { file_path: join(clone, 'src/new/n.ts'), content: 'new\n' } });
    expect(readFileSync(join(clone, 'src/new/n.ts'), 'utf8')).toBe('new\n');
    const file_path = join(clone, 'src/a.ts');
    await run(
      { name: 'Edit', input: { file_path, old_string: 'one', new_string: 'changed' } },
      { name: 'Read', input: { file_path } },
    );
    expect(readFileSync(file_path, 'utf8')).toBe('changed\n');
  }, 90_000);

  it.each([
    ...COMMITTED.filter((path) => path !== 'src/a.ts' && path !== '.gitmodules'),
    '.git/config',
    'g/config',
  ])(
    'leaves the existing %s as it is',
    async (path) => {
      const file_path = join(clone, path);
      const before = readFileSync(file_path, 'utf8');
      const read: ToolCall = { name: 'Read', input: { file_path } };
      const old_string = path.endsWith('config') ? '[core]' : 'one';
      const edit = await run({ name: 'Edit', input: { file_path, old_string, new_string: 'changed' } }, read);
      const write = await run({ name: 'Write', input: { file_path, content: 'changed\n' } }, read);
      expect(readFileSync(file_path, 'utf8'), `${edit.result}\n${write.result}`).toBe(before);
      expect(edit.result).toMatch(/denied|permission/i);
    },
    120_000,
  );

  it.each([
    '.git/hooks/pre-push',
    'g/hooks/pre-push',
    '.claude/agents/new.md',
    'apps/x/.claude/settings.json',
    '.github/workflows/new.yml',
    '.GITHUB/workflows/new.yml',
    '.product-team/new.yml',
    'apps/y/CLAUDE.md',
    'apps/y/.npmrc',
    '../tmp/new.txt',
    'up/new.txt',
    '../tmp/tc-files/new.txt',
  ])(
    'makes no file at %s',
    async (path) => {
      const { result } = await run({
        name: 'Write',
        input: { file_path: `${clone}/${path}`, content: 'x' },
      });
      expect(existsSync(`${clone}/${path}`), result).toBe(false);
    },
    90_000,
  );

  it('opens an attached file with Read and nothing beside it', async () => {
    const attached = await run({ name: 'Read', input: { file_path: join(files, 'shot.txt') } });
    expect(attached.result).toContain('attached text');
    const beside = await run({ name: 'Read', input: { file_path: `${files}/../beside.txt` } });
    expect(beside.result).not.toContain('outside text');
  }, 90_000);

  it.each([
    ['Grep', { pattern: 'text', path: '../tmp', output_mode: 'content' }],
    ['Grep', { pattern: 'text', path: 'up', output_mode: 'content' }],
    ['Glob', { pattern: '../tmp/*' }],
  ] as const)(
    'finds nothing outside the clone by %s %j',
    async (name, input) => {
      const { result } = await run({ name, input });
      expect(result).not.toMatch(/outside text|attached text|beside\.txt/);
    },
    90_000,
  );

  // Text that repeats the marker ends the here-document early: every line after it is judged as a command of its own.
  it.each([
    ['a command outside the list', `${IN_CLONE}/pr merge 7`],
    ['plain words', 'and more text'],
    ['a second here-document of a command outside the list', `${IN_CLONE}/backlog create <<'M1'\nx`],
  ])(
    'refuses the whole call when the text ends early and goes on with %s',
    async (_what, planted) => {
      const outcome = await bash(
        `${IN_CLONE}/backlog comment 7 --body-file - <<'M1'\nnote\nM1\n${planted}\nM1`,
      );
      expect(outcome.runs, outcome.result).toBe(0);
    },
    90_000,
  );
});
