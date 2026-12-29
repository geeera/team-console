/**
 * The tool set and edit rules of a confined session (#1567). Both are runner constants from `KindLaunch`, never read
 * from the repository, `project.yml` or the console, and still judged here, so a table row that would end a rule
 * early, reach outside the clone or open every path fails the launch instead of widening it.
 */

export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** The tools an `Edit(...)` rule governs: none of them may be in a session without one. */
export const WRITE_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

/**
 * One path segment: plain characters and `*`, never `.` or `..`. No `(`, `)`, `,`, `:`, space, quote, backslash,
 * `~`, `?`, `[`, `{` or `!`: each could end the rule, start another or change what the glob matches.
 */
const SEGMENT = /^[A-Za-z0-9._*-]{1,128}$/;
const DOTS_ONLY = /^\.+$/;
const GLOB_MAX = 256;

/**
 * Whether `glob` stays inside the session's working directory, the clone: `./` then segments. An absolute path, `~`
 * and `..` reach outside it; an empty glob would make a bare `Edit` rule, which allows every path.
 */
export function isCloneGlob(glob: string): boolean {
  if (glob.length > GLOB_MAX || !glob.startsWith('./')) {
    return false;
  }
  const segments = glob.slice(2).split('/');
  return segments.every((segment) => SEGMENT.test(segment) && !DOTS_ONLY.test(segment));
}

/** The folder `files get` stores a job's attached files in, under the job's `TMPDIR` (the plugin's `ptlib/files.py`). */
export const JOB_FILES_FOLDER = 'tc-files';

/** An absolute folder of plain segments, `*` included in none: the runner's own path, judged like every rule. */
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const FOLDER_MAX = 1024;

/**
 * The one read rule outside the clone (#1567): what is under `<temp folder>/tc-files`, by its absolute path (`//` is
 * how the CLI spells one; a single `/` would mean the settings file's folder). Nothing else of the temp folder.
 */
export function jobFilesRuleOf(tempFolder: string): string {
  const segments = tempFolder.split('/');
  if (
    tempFolder.length > FOLDER_MAX ||
    segments.length < 3 ||
    segments[0] !== '' ||
    !segments.slice(1).every((segment) => PLAIN_SEGMENT.test(segment) && !DOTS_ONLY.test(segment))
  ) {
    throw new RangeError('the job temp folder must be an absolute path of plain segments');
  }
  return `Read(/${tempFolder}/${JOB_FILES_FOLDER}/**)`;
}

export interface ConfinedToolSet {
  /** The `--tools` value. */
  readonly tools: string;
  /** `Edit(<glob>)` rules, before the command rules in `--allowedTools`. */
  readonly editRules: readonly string[];
  /** `Edit(<glob>)` rules for `--disallowedTools`: closed whatever `editRules` opens. */
  readonly closedRules: readonly string[];
}

/**
 * Judges a confined session's tools and edit globs. A write tool needs at least one edit glob, and an edit glob needs
 * a write tool: without the pair the rule either allows nothing or the tool asks nobody under `dontAsk`.
 */
export function confinedToolSetOf(
  tools: readonly string[],
  edits: readonly string[],
  disallowedTools: readonly string[],
  closedToEdits: readonly string[] = [],
): ConfinedToolSet {
  if (tools.length === 0 || !tools.every((tool) => TOOL_NAME.test(tool))) {
    throw new RangeError('tools must be tool names');
  }
  if (new Set(tools).size !== tools.length) {
    throw new RangeError('tools must name each tool once');
  }
  if (tools.some((tool) => disallowedTools.includes(tool))) {
    throw new RangeError('tools must not name a disallowed tool');
  }
  if (![...edits, ...closedToEdits].every(isCloneGlob)) {
    throw new RangeError('edits must be ./-relative globs inside the clone');
  }
  const writes = tools.some((tool) => WRITE_TOOLS.includes(tool));
  if (writes && edits.length === 0) {
    throw new RangeError('a write tool needs at least one edit glob');
  }
  if (!writes && edits.length + closedToEdits.length > 0) {
    throw new RangeError('an edit glob needs a write tool');
  }
  const ruleOf = (glob: string): string => `Edit(${glob})`;
  return { tools: tools.join(','), editRules: edits.map(ruleOf), closedRules: closedToEdits.map(ruleOf) };
}
