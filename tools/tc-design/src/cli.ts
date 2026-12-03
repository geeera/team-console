import { checkFile, filesOf } from './check-files';

export interface CliIo {
  readonly cwd: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const USAGE = 'usage: tc-design check <design.json | glob>...';

/**
 * `tc-design check <files>`: 0 when every document is valid (or none matched), 1 when one is not, 2 on a usage
 * error or a named path that does not exist.
 */
export function runCli(args: readonly string[], io: CliIo): number {
  const [command, ...patterns] = args;
  if (command !== 'check' || patterns.length === 0) {
    io.err(USAGE);
    return 2;
  }
  const { files, missing } = filesOf(patterns, io.cwd);
  for (const path of missing) io.err(`tc-design: no such file: ${path}`);
  if (missing.length > 0) return 2;

  let invalid = 0;
  for (const file of files) {
    const result = checkFile(file, io.cwd);
    if (result.ok) {
      io.out(`ok    ${file}`);
    } else {
      invalid += 1;
      const { code, path, detail } = result.problem;
      io.out(`FAIL  ${file}: ${code}${path === '' ? '' : ` at ${path}`}: ${detail}`);
    }
  }
  io.out(
    files.length === 0
      ? 'tc-design: no design documents matched'
      : `tc-design: ${files.length - invalid} valid, ${invalid} invalid`,
  );
  return invalid === 0 ? 0 : 1;
}
