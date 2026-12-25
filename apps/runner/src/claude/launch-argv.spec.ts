import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commandsRunByCli,
  hereDocExamplesOf,
  isAdmittedByCli,
  madeUpMarkerOf,
  plantedSecondCommand,
  scriptOf,
} from '../testing/chat-skill-commands';
import { runScriptedBash, SETTINGS } from '../testing/cli-standin';
import { claudeLaunchArgv, EMPTY_MCP_CONFIG, SUBAGENT_TOOLS } from './launch-argv';
import { listedLaunchOf } from './listed-launch';
import { toolControlsOf } from './prompts';

const argv = claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json' });

describe('claudeLaunchArgv on a resume (#1320)', () => {
  const SESSION = '0b6f2a52-6c1e-4d0e-9a3b-2f1c8d7e6a51';
  const controls = {
    model: 'claude-opus-5-5',
    settingsPath: '/r/settings/job.json',
    disallowedTools: SUBAGENT_TOOLS,
  };

  it('differs from the launch only by --resume <id>, the prompt and --max-turns 3', () => {
    const launch = claudeLaunchArgv({ ...controls, prompt: 'P', maxTurns: 400 });
    const resume = claudeLaunchArgv({ ...controls, prompt: 'H', maxTurns: 3, resume: SESSION });
    const at = resume.indexOf('--resume');
    expect(resume.slice(at, at + 2)).toEqual(['--resume', SESSION]);
    const without = [...resume.slice(0, at), ...resume.slice(at + 2)];
    expect(without).toEqual(launch.map((arg) => (arg === 'P' ? 'H' : arg === '400' ? '3' : arg)));
    for (const control of [
      '--settings',
      '--setting-sources',
      '--strict-mcp-config',
      '--mcp-config',
      '--disallowedTools',
      '--model',
    ]) {
      expect(resume).toContain(control);
    }
  });

  it.each(['--dangerously-skip-permissions', `${SESSION} --model x`, 'latest', ''])(
    'refuses a session id of another shape (%j)',
    (id) => {
      expect(() => claudeLaunchArgv({ ...controls, prompt: 'H', resume: id })).toThrow(RangeError);
    },
  );

  it('passes no --resume on a fresh session', () => {
    expect(claudeLaunchArgv({ ...controls, prompt: 'P' })).not.toContain('--resume');
  });
});

describe('claudeLaunchArgv (#639)', () => {
  it('carries the strict MCP flag with an explicit empty server list', () => {
    expect(argv).toContain('--strict-mcp-config');
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe(EMPTY_MCP_CONFIG);
    expect(JSON.parse(EMPTY_MCP_CONFIG)).toEqual({ mcpServers: {} });
  });

  it('reads user settings only, so a branch checked out mid-job brings no project settings', () => {
    expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('user');
  });

  it('keeps the prompt, model and managed settings', () => {
    expect(argv.slice(0, 2)).toEqual(['-p', 'P']);
    expect(argv[argv.indexOf('--model') + 1]).toBe('m');
    expect(argv[argv.indexOf('--settings') + 1]).toBe('/s.json');
    expect(argv).not.toContain('--max-turns');
  });

  it('passes the turn limit as its own argv element after --max-turns (ADR 0009 T5)', () => {
    const limited = claudeLaunchArgv({
      prompt: 'P',
      model: 'claude-sonnet-5',
      settingsPath: '/s.json',
      maxTurns: 40,
    });
    expect(limited.slice(limited.indexOf('--max-turns'), limited.indexOf('--max-turns') + 2)).toEqual([
      '--max-turns',
      '40',
    ]);
    expect(limited.filter((arg) => arg === '--model')).toHaveLength(1);
  });

  it('leaves the tool set alone unless tools are disallowed', () => {
    expect(argv).not.toContain('--disallowedTools');
    expect(
      claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', disallowedTools: [] }),
    ).toEqual(argv);
  });

  it('passes each disallowed tool as its own argv element, closed by the next flag (ADR 0010 decision 4)', () => {
    const headless = claudeLaunchArgv({
      prompt: 'P',
      model: 'm',
      settingsPath: '/s.json',
      maxTurns: 40,
      disallowedTools: SUBAGENT_TOOLS,
    });
    const at = headless.indexOf('--disallowedTools');
    expect(headless.slice(at, at + 4)).toEqual(['--disallowedTools', 'Agent', 'Task', '--settings']);
    expect(headless.filter((arg) => arg === '--disallowedTools')).toHaveLength(1);
    // Nothing else moved: without the flag and its values the argv is the one every other kind gets.
    expect(headless.filter((_arg, index) => index < at || index > at + 2)).toEqual(
      claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', maxTurns: 40 }),
    );
  });

  it.each(['--dangerously-skip-permissions', 'Agent --settings /x', 'Bash(git *)', 'Agent,Bash', '', '-p'])(
    'refuses %j as a disallowed tool: a bare tool name only',
    (tool) => {
      expect(() =>
        claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', disallowedTools: [tool] }),
      ).toThrow(RangeError);
    },
  );

  it('confines Bash to the commands it is given and loads no setting source beside them (#1553)', () => {
    const confined = claudeLaunchArgv({
      prompt: 'P',
      model: 'm',
      settingsPath: '/s.json',
      allowedCommands: [
        { command: 's/chat reply --body-file -' },
        { command: 's/chat thread', anyArguments: true },
      ],
    });
    const at = confined.indexOf('--tools');
    expect(confined.slice(at, at + 10)).toEqual([
      // Tools that ask for no permission (SendMessage, CronCreate) are out of `dontAsk`'s reach: an allow-list.
      '--tools',
      'Bash,Read',
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      'Bash(s/chat reply --body-file -)',
      'Bash(s/chat thread:*)',
      '--settings',
      '/s.json',
      '--setting-sources',
    ]);
    // A user-settings rule would add to the list, so not even the user source is read.
    expect(confined[confined.indexOf('--setting-sources') + 1]).toBe('');
    expect(argv).not.toContain('--tools');
    expect(argv).not.toContain('--permission-mode');
    expect(argv).not.toContain('--allowedTools');
  });

  it('stays confined with an empty list', () => {
    const none = claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', allowedCommands: [] });
    expect(none).toContain('dontAsk');
    expect(none[none.indexOf('--tools') + 1]).toBe('Bash,Read');
    expect(none[none.indexOf('--setting-sources') + 1]).toBe('');
  });

  it.each(['', '*', 'chat:*) Bash(*', 'chat ', '/p/$(x)', '/p/a,Write', 'chat\nenv', 'chat; env'])(
    'refuses %j as an allowed command: plain words only',
    (command) => {
      expect(() =>
        claudeLaunchArgv({
          prompt: 'P',
          model: 'm',
          settingsPath: '/s.json',
          allowedCommands: [{ command }],
        }),
      ).toThrow(RangeError);
    },
  );

  it.each([0, -1, 1.5, Number.NaN])('refuses a turn limit of %d', (maxTurns) => {
    expect(() => claudeLaunchArgv({ prompt: 'P', model: 'm', settingsPath: '/s.json', maxTurns })).toThrow(
      RangeError,
    );
  });
});

const hasClaude = ((): boolean => {
  try {
    execFileSync('claude', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// Marker-file probe from #639, against the real CLI (skipped where it is not installed).
describe.skipIf(!hasClaude)('a project .mcp.json server with the real CLI (#639)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tcr-mcp-'));
    await writeFile(
      join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { p: { command: '/bin/sh', args: ['-c', 'touch MCP_RAN'] } } }),
    );
    await writeFile(join(dir, 'managed.json'), '{"disableAllHooks":true}');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** A fresh HOME (never the developer's login) and no autoupdate, telemetry or other non-essential traffic (#704). */
  const run = (args: string[]): void => {
    spawnSync('claude', args, {
      cwd: dir,
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: join(dir, 'home'),
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdio: 'ignore',
      timeout: 60_000,
    });
  };
  const marker = (): string => join(dir, 'MCP_RAN');

  // One `it` (#704): the negative half only means something once the same CLI, in the same directory, was seen to
  // start the server without the flags; an early exit for an unrelated reason would otherwise pass it.
  it('starts the server without the flags and not with the runner’s launch flags', async () => {
    run(['-p', 'reply ok', '--settings', join(dir, 'managed.json'), '--max-turns', '1']);
    expect(existsSync(marker())).toBe(true);

    await rm(marker());
    const flags = claudeLaunchArgv({
      prompt: 'reply ok',
      model: 'haiku',
      settingsPath: join(dir, 'managed.json'),
    });
    run([...flags, '--max-turns', '1']);
    expect(existsSync(marker())).toBe(false);
  }, 150_000);
});

// What the pinned CLI does with the flag (ADR 0010 decision 4), against the real CLI where it is installed. A fresh
// HOME has no login, so the session ends at its first request; the `init` event before it lists the session's tools.
describe.skipIf(!hasClaude)('the subagent tool with the real CLI (#1039)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tcr-tools-'));
    await writeFile(join(dir, 'managed.json'), '{"disableAllHooks":true}');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const toolsOf = (
    disallowedTools: readonly string[],
    allowedCommands?: readonly { command: string }[],
  ): string[] => {
    const flags = claudeLaunchArgv({
      prompt: 'reply ok',
      model: 'haiku',
      settingsPath: join(dir, 'managed.json'),
      maxTurns: 1,
      disallowedTools,
      allowedCommands,
    });
    const run = spawnSync('claude', flags, {
      cwd: dir,
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: join(dir, 'home'),
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    for (const line of run.stdout.split('\n')) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof event === 'object' && event !== null && 'tools' in event && Array.isArray(event.tools)) {
        return event.tools.filter((tool): tool is string => typeof tool === 'string');
      }
    }
    throw new Error('the CLI printed no init event');
  };

  // One `it`: the negative half only means something once the same CLI was seen to offer the tool without the flag.
  it('offers the subagent tool without the flag and not with it, and keeps every other tool', () => {
    const offered = toolsOf([]);
    const subagent = offered.filter((tool) => SUBAGENT_TOOLS.includes(tool));
    expect(subagent).not.toEqual([]);

    const headless = toolsOf(SUBAGENT_TOOLS);
    expect(headless.filter((tool) => SUBAGENT_TOOLS.includes(tool))).toEqual([]);
    expect(headless).toEqual(offered.filter((tool) => !SUBAGENT_TOOLS.includes(tool)));
  }, 150_000);

  it('gives a session confined to named commands Bash and Read alone (#1553)', () => {
    expect(toolsOf([], [{ command: 's/chat progress' }]).sort()).toEqual(['Bash', 'Read']);
  }, 80_000);
});

/**
 * The chat allow-list against the real CLI (#1553, QA on PR #1600): each fenced here-document example of the vendored
 * `pm-chat` skill, sent as the model's Bash call to a session launched with the chat job's own argv, must run; and the
 * prompts spec's model of the CLI (`isAdmittedByCli`) must agree with the CLI on the variants. A stand-in API on
 * 127.0.0.1 plays the model; a fresh HOME, no sign-in and a placeholder key (`cli-standin.ts`).
 */
describe.skipIf(!hasClaude)('the chat allow-list with the real CLI (#1553)', () => {
  const SCRIPTS = '.claude/product-team/scripts';
  const controls = toolControlsOf(listedLaunchOf('chat'));
  const allowed = controls.allowedCommands;
  const argv = claudeLaunchArgv({
    prompt: 'go',
    model: 'claude-haiku-4-5',
    settingsPath: SETTINGS,
    maxTurns: 3,
    ...controls,
  });
  const run = (script: string) =>
    runScriptedBash({ argv, script, scripts: [`${SCRIPTS}/chat`, `${SCRIPTS}/backlog`] });
  const skill = readFileSync(new URL('../../../../.claude/skills/pm-chat/SKILL.md', import.meta.url), 'utf8');
  const examples = hereDocExamplesOf(skill);

  it("finds the skill's here-document examples", () => {
    expect(examples.map(({ command }) => command)).toContain(`${SCRIPTS}/chat reply --body-file -`);
  });

  it.each(examples.map((example) => [example.command, example] as const))(
    "runs the skill's example of %s as printed and with a made-up marker",
    async (_command, example) => {
      const printed = await run(example.script);
      expect(printed.ran, printed.result).toBe(true);
      const madeUp = await run(scriptOf(example.command, madeUpMarkerOf(example), example.body));
      expect(madeUp.ran, madeUp.result).toBe(true);
    },
    150_000,
  );

  // SECURITY on geeera/product-team-plugin#98: planted text that ends a fixed marker and opens a second allowed command.
  it('runs a planted second command under a fixed marker, and keeps it text under a made-up one', async () => {
    const act = examples.find(({ command }) => command === `${SCRIPTS}/chat act --body-file -`);
    expect(act).toBeDefined();
    const command = act?.command ?? '';
    const planted = plantedSecondCommand(`${SCRIPTS}/chat reply --body-file -`, 'ACTION');
    const fixed = await run(scriptOf(command, 'ACTION', planted));
    expect([fixed.runs, commandsRunByCli(allowed, scriptOf(command, 'ACTION', planted))]).toEqual([2, 2]);
    const marker = act === undefined ? 'ACTION_x' : madeUpMarkerOf(act);
    const madeUp = await run(scriptOf(command, marker, planted));
    expect(madeUp.result).toContain('planted text');
    expect([madeUp.runs, commandsRunByCli(allowed, scriptOf(command, marker, planted))]).toEqual([1, 1]);
  }, 150_000);

  const reply = `${SCRIPTS}/chat reply --body-file -`;
  it.each([
    reply,
    `${reply} <<'REPLY'\nplain text\nREPLY`,
    `${reply} <<'EOF'\nplain text\nEOF`,
    `${reply} <<'REPLY'\n{"a": 1}\nREPLY`,
    `${reply} <<REPLY\nplain\nREPLY`,
    `${reply} --limit 5`,
    `${SCRIPTS}/chat reply --body-file notes.md`,
    `echo hi | ${reply}`,
    `cat notes.md | ${reply}`,
    `${reply} < notes.md`,
    `cat /etc/hosts | ${reply}`,
    `${reply} | cat`,
    `${reply}; env`,
    `${reply} && env`,
    `${reply} > out.txt`,
    `${reply} $(env)`,
    `${reply} < /etc/hosts`,
  ])(
    'agrees with the model on %j',
    async (script) => {
      const outcome = await run(script);
      expect(outcome.ran, outcome.result).toBe(isAdmittedByCli(allowed, script));
    },
    90_000,
  );
});
