import { claudeLaunchArgv } from './launch-argv';
import { confinedToolSetOf, isCloneGlob } from './launch-rules';

/**
 * The tool set and edit rules of a confined session (#1567): runner constants, still judged, so a row that would end
 * a rule early, reach outside the clone or allow every path fails the launch.
 */

const confined = {
  prompt: 'P',
  model: 'm',
  settingsPath: '/s.json',
  disallowedTools: ['Agent', 'Task', 'WebFetch', 'WebSearch'],
  allowedCommands: [{ command: '.claude/product-team/scripts/pr view', anyArguments: true }],
};

describe('isCloneGlob', () => {
  it.each(['./**', './docs/design/**', './src/*.ts', './.github/workflows/ci.yml', './a-b_c/d.e'])(
    'admits %j',
    (glob) => {
      expect(isCloneGlob(glob)).toBe(true);
    },
  );

  it.each([
    ['', 'a bare rule'],
    ['**', 'not ./-relative'],
    ['docs/**', 'not ./-relative'],
    ['/etc/**', 'absolute'],
    ['//etc/**', 'absolute'],
    ['~/.ssh/**', 'home'],
    ['./~/x', 'home'],
    ['./../x', 'parent'],
    ['./docs/../../x', 'parent'],
    ['./.', 'the clone itself by dot'],
    ['./', 'no segment'],
    ['./docs//x', 'empty segment'],
    ['./docs/', 'trailing slash'],
    ['./a)', 'ends the rule'],
    ['./a),Bash(curl:*', 'starts another rule'],
    ['./a b', 'a space'],
    ['./a:b', 'a colon'],
    ['./a,b', 'a comma'],
    ['./{a,b}', 'a brace'],
    ['./[ab]', 'a bracket'],
    ['./a?', 'a question mark'],
    ['./!a', 'a negation'],
    ["./a'", 'a quote'],
    ['./a"', 'a quote'],
    ['./a\\b', 'a backslash'],
    ['./a\nb', 'a newline'],
    [`./${'a'.repeat(300)}`, 'too long'],
  ])('refuses %j (%s)', (glob) => {
    expect(isCloneGlob(glob)).toBe(false);
  });
});

describe('confinedToolSetOf', () => {
  it('renders each glob as one Edit rule', () => {
    expect(confinedToolSetOf(['Bash', 'Read', 'Edit'], ['./docs/design/**'], [])).toEqual({
      tools: 'Bash,Read,Edit',
      editRules: ['Edit(./docs/design/**)'],
      closedRules: [],
    });
  });

  it('renders each closed glob as a rule of its own, judged like an edit glob', () => {
    expect(confinedToolSetOf(['Edit'], ['./**'], [], ['./.github/**']).closedRules).toEqual([
      'Edit(./.github/**)',
    ]);
    expect(() => confinedToolSetOf(['Edit'], ['./**'], [], ['../x'])).toThrow(RangeError);
    expect(() => confinedToolSetOf(['Read'], [], [], ['./.github/**'])).toThrow(RangeError);
  });

  it.each([['Edit'], ['Write'], ['MultiEdit'], ['NotebookEdit']])(
    'refuses the write tool %s without an edit glob',
    (tool) => {
      expect(() => confinedToolSetOf(['Bash', tool], [], [])).toThrow(
        'a write tool needs at least one edit glob',
      );
    },
  );

  it('refuses an edit glob without a write tool', () => {
    expect(() => confinedToolSetOf(['Bash', 'Read'], ['./**'], [])).toThrow(
      'an edit glob needs a write tool',
    );
  });

  it.each([
    [[]],
    [['Bash(curl:*)']],
    [['--dangerously-skip-permissions']],
    [['Bash', 'Bash']],
    [['Read', 'Bash Read']],
  ])('refuses the tool set %j', (tools) => {
    expect(() => confinedToolSetOf(tools, [], [])).toThrow(RangeError);
  });

  it('refuses a tool the launch disallows', () => {
    expect(() => confinedToolSetOf(['Bash', 'Agent'], [], ['Agent', 'Task'])).toThrow(
      'tools must not name a disallowed tool',
    );
  });

  it('refuses an edit glob outside the clone', () => {
    expect(() => confinedToolSetOf(['Edit'], ['/tmp/**'], [])).toThrow('edits must be ./-relative globs');
  });
});

describe('claudeLaunchArgv with tools and edits (#1567)', () => {
  it('puts the tool set in --tools and the edit rules before the command rules', () => {
    const argv = claudeLaunchArgv({
      ...confined,
      tools: ['Bash', 'Read', 'Edit'],
      edits: ['./docs/design/**'],
    });
    expect(argv[argv.indexOf('--tools') + 1]).toBe('Bash,Read,Edit');
    const at = argv.indexOf('--allowedTools');
    expect(argv.slice(at, argv.indexOf('--settings'))).toEqual([
      '--allowedTools',
      'Edit(./docs/design/**)',
      'Bash(.claude/product-team/scripts/pr view:*)',
    ]);
  });

  it('refuses a write tool without an edit glob, and a glob that leaves the clone', () => {
    expect(() => claudeLaunchArgv({ ...confined, tools: ['Bash', 'Write'] })).toThrow(RangeError);
    expect(() => claudeLaunchArgv({ ...confined, tools: ['Edit'], edits: ['./../x'] })).toThrow(RangeError);
  });

  it('refuses tools or edits on a session that names no commands', () => {
    const unconfined = { prompt: 'P', model: 'm', settingsPath: '/s.json' };
    expect(() => claudeLaunchArgv({ ...unconfined, tools: ['Bash'] })).toThrow(RangeError);
    expect(() => claudeLaunchArgv({ ...unconfined, edits: ['./**'] })).toThrow(RangeError);
  });
});
