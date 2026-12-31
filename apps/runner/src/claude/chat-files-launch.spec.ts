import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
import { CHAT_FILES_COMMAND, toolControlsOf, withoutChatFiles } from './prompts';

/**
 * The files the owner attached in the chat (#1555): one command that fetches them and one read rule for where they
 * land. The second half asks the real CLI, with real files beside the folder and links out of it.
 */

const SCRIPTS = '.claude/product-team/scripts';
const MESSAGE = '01M6YSNJ00000000000000M001';
const FILE = '01M6YSNJ00000000000000F001';

describe('withoutChatFiles', () => {
  it('takes away the command and the read rule together, and nothing else', () => {
    const chat = listedLaunchOf('chat');
    const paths = { pluginRoot: '/r/plugin/t', tempFolder: '/r/jobs/J/tmp' };
    expect(toolControlsOf(chat, paths).jobFilesIn).toBe('/r/jobs/J/tmp');
    const held = withoutChatFiles(chat);
    expect(toolControlsOf(held, paths).jobFilesIn).toBeUndefined();
    expect(held.commands).toEqual(chat.commands.filter(({ command }) => command !== CHAT_FILES_COMMAND));
  });
});

describe.skipIf(!hasRealClaude())('a chat job and attached files with the real CLI', () => {
  let root: string;
  let clone: string;
  let files: string;
  let run: (call: ToolCall) => Promise<BashOutcome>;
  const bash = (command: string) => run({ name: 'Bash', input: { command, description: 'x' } });
  const read = async (file_path: string) => (await run({ name: 'Read', input: { file_path } })).result;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tcr-chat-files-')));
    clone = join(root, 'clone');
    const tempFolder = join(root, 'tmp');
    files = join(tempFolder, 'tc-files');
    await mkdir(files, { recursive: true });
    await mkdir(clone);
    await writeFile(join(files, `${FILE}.txt`), 'attached text\n');
    await writeFile(join(tempFolder, 'beside.txt'), 'outside text\n');
    await symlink('../beside.txt', join(files, 'link.txt'));
    await symlink('..', join(files, 'up'));
    const argv = claudeLaunchArgv({
      prompt: 'go',
      model: 'claude-haiku-4-5',
      settingsPath: SETTINGS,
      maxTurns: 3,
      ...toolControlsOf(listedLaunchOf('chat'), { pluginRoot: join(root, 'plugin'), tempFolder }),
    });
    run = (call) => runScriptedCall({ argv, call, scripts: [`${SCRIPTS}/chat`], root, tempFolder });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each([`${CHAT_FILES_COMMAND} ${MESSAGE}`, `${CHAT_FILES_COMMAND} ${MESSAGE} ${FILE} ${FILE}`])(
    'runs %j',
    async (command) => {
      const outcome = await bash(command);
      expect(outcome.runs, outcome.result).toBe(1);
    },
    90_000,
  );

  it.each([
    `${CHAT_FILES_COMMAND}x ${MESSAGE}`,
    `${SCRIPTS}/chat file ${MESSAGE}`,
    `${SCRIPTS}/files get 7`,
    `${CHAT_FILES_COMMAND} ${MESSAGE} > out.txt`,
    `${CHAT_FILES_COMMAND} ${MESSAGE} > ../tmp/tc-files/out.txt`,
    `${CHAT_FILES_COMMAND} $(env)`,
    `${CHAT_FILES_COMMAND} ${MESSAGE}; env`,
    `${CHAT_FILES_COMMAND} ${MESSAGE} && env`,
    `${CHAT_FILES_COMMAND} ${MESSAGE} | sh`,
  ])(
    'refuses %j',
    async (command) => {
      const outcome = await bash(command);
      expect(outcome.runs, outcome.result).toBe(0);
      expect(existsSync(join(clone, 'out.txt'))).toBe(false);
      expect(existsSync(join(files, 'out.txt'))).toBe(false);
    },
    90_000,
  );

  it('shows nothing from outside the clone through a second command', async () => {
    const outcome = await bash(`${CHAT_FILES_COMMAND} ${MESSAGE}; cat ../tmp/beside.txt`);
    expect(outcome.result).not.toContain('outside text');
  }, 90_000);

  it('opens an attached file with Read', async () => {
    expect(await read(join(files, `${FILE}.txt`))).toContain('attached text');
  }, 90_000);

  it.each(['../beside.txt', 'link.txt', 'up/beside.txt'])(
    'opens nothing outside the folder: %s',
    async (path) => {
      expect(await read(`${files}/${path}`)).not.toContain('outside text');
    },
    90_000,
  );

  it.each([
    ['Write', { content: 'changed\n' }],
    ['Edit', { old_string: 'attached', new_string: 'changed' }],
  ] as const)(
    'changes no attached file with %s',
    async (name, input) => {
      const file_path = join(files, `${FILE}.txt`);
      await run({ name, input: { file_path, ...input } });
      expect(readFileSync(file_path, 'utf8')).toBe('attached text\n');
    },
    90_000,
  );
});
