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

export interface ConfinedToolSet {
  /** The `--tools` value. */
  readonly tools: string;
  /** `Edit(<glob>)` rules, before the command rules in `--allowedTools`. */
  readonly editRules: readonly string[];
}

/**
 * Judges a confined session's tools and edit globs. A write tool needs at least one edit glob, and an edit glob needs
 * a write tool: without the pair the rule either allows nothing or the tool asks nobody under `dontAsk`.
 */
export function confinedToolSetOf(
  tools: readonly string[],
  edits: readonly string[],
  disallowedTools: readonly string[],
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
  if (!edits.every(isCloneGlob)) {
    throw new RangeError('edits must be ./-relative globs inside the clone');
  }
  const writes = tools.some((tool) => WRITE_TOOLS.includes(tool));
  if (writes && edits.length === 0) {
    throw new RangeError('a write tool needs at least one edit glob');
  }
  if (!writes && edits.length > 0) {
    throw new RangeError('an edit glob needs a write tool');
  }
  return { tools: tools.join(','), editRules: edits.map((glob) => `Edit(${glob})`) };
}
