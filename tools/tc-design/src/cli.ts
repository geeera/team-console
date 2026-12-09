import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DESIGN_COMPONENTS,
  DESIGN_DEVICE_SIZE,
  DESIGN_DOC_MAX_BYTES,
  DESIGN_DOC_SCHEMA,
  DESIGN_ICONS,
  DESIGN_LANGS,
  DESIGN_TOKENS,
  parseDesignDoc,
  type DesignLang,
} from '@shared/contracts';
import { applyRevision, designFileTextOf } from './apply-revision';
import { checkFile, filesOf } from './check-files';
import {
  SHOTS_MAX,
  playwrightRenderer,
  screensJsonOf,
  shotsOf,
  staleShotsOf,
  type FrameRenderer,
  type PwChromium,
} from './shoot';

export interface CliIo {
  readonly cwd: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** How `shoot` draws frames; the default drives the renderer page in Playwright's Chromium from the cwd's packages. */
  readonly renderer?: (rendererHtml: string, lang: DesignLang) => Promise<FrameRenderer>;
}

const USAGE = [
  'usage: tc-design check <design.json | glob>...',
  '       tc-design apply <design.json> <revision.json>',
  '       tc-design shoot <design.json> --renderer <renderer.html> [--lang <lang>]',
  '       tc-design registry',
].join('\n');

/** A revision as `GET …/revisions/:id` answers it is bounded by the route's own limits; a file far past it is not one. */
const REVISION_MAX_BYTES = 512 * 1024;
/** The renderer page is one self-contained document of about half a megabyte. */
const RENDERER_MAX_BYTES = 8 * 1024 * 1024;

class UsageError extends Error {}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function readBounded(cwd: string, file: string, max: number, what: string): string {
  const path = resolve(cwd, file);
  let size: number;
  try {
    size = statSync(path).size;
  } catch (error) {
    if (isMissing(error)) throw new UsageError(`tc-design: no such file: ${file}`);
    throw error;
  }
  if (size > max) {
    throw new UsageError(`tc-design: ${what} ${file} is ${String(size)} bytes, over ${String(max)}`);
  }
  return readFileSync(path, 'utf8');
}

function reasonText(reason: { code: string; path: string; detail: string }): string {
  return `${reason.code}${reason.path === '' ? '' : ` at ${reason.path}`}: ${reason.detail}`;
}

/**
 * - `check <files>`: 0 when every document is valid (or none matched), 1 when one is not.
 * - `apply <design.json> <revision.json>`: the revision's ops written into the file; 0 when all applied, 3 when some
 *   no longer fit (the rest is written and the misses listed), 1 when the design or the revision is invalid.
 * - `shoot <design.json> --renderer <page>`: every frame in each theme into the file's folder, then `screens.json`.
 * - `registry`: the components, props, slots, icons and token names a document may use, as JSON.
 * Every command answers 2 on a usage error.
 */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case 'check':
        return check(rest, io);
      case 'apply':
        return apply(rest, io);
      case 'shoot':
        return await shoot(rest, io);
      case 'registry':
        if (rest.length > 0) throw new UsageError(USAGE);
        io.out(registryText());
        return 0;
      default:
        throw new UsageError(USAGE);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      return 2;
    }
    throw error;
  }
}

/**
 * What a designer may write, straight from the contract the check enforces, so no copy of it drifts: the
 * component specs without their read-only `tokens`, and every token name by kind.
 */
export function registryText(): string {
  const components = Object.fromEntries(
    Object.entries(DESIGN_COMPONENTS).map(([name, spec]) => [
      name,
      { source: spec.source, acceptsChildren: spec.acceptsChildren, slots: spec.slots, props: spec.props },
    ]),
  );
  return JSON.stringify(
    {
      schema: DESIGN_DOC_SCHEMA,
      devices: DESIGN_DEVICE_SIZE,
      tokens: DESIGN_TOKENS,
      icons: DESIGN_ICONS,
      components,
    },
    null,
    2,
  );
}

function check(patterns: readonly string[], io: CliIo): number {
  if (patterns.length === 0) throw new UsageError(USAGE);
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
      io.out(`FAIL  ${file}: ${reasonText(result.reason)}`);
    }
  }
  io.out(
    files.length === 0
      ? 'tc-design: no design documents matched'
      : `tc-design: ${files.length - invalid} valid, ${invalid} invalid`,
  );
  return invalid === 0 ? 0 : 1;
}

/**
 * Words, comments and the note are the owner's text: each is printed as one JSON string, so a line break or a marker
 * in it never starts a line of its own where the designer reads this output.
 */
function apply(args: readonly string[], io: CliIo): number {
  if (args.length !== 2) throw new UsageError(USAGE);
  const [designFile, revisionFile] = args as [string, string];
  const escape = roundEscapeOf(io.cwd, designFile);
  if (escape !== null) {
    io.out(`FAIL  ${designFile}: ${escape}`);
    return 1;
  }
  const docText = readBounded(io.cwd, designFile, DESIGN_DOC_MAX_BYTES, 'design');
  const revisionText = readBounded(io.cwd, revisionFile, REVISION_MAX_BYTES, 'revision');
  const result = applyRevision(docText, revisionText);
  if (!result.ok) {
    io.out(`FAIL  ${designFile}: ${result.detail}`);
    return 1;
  }
  if (result.applied.length > 0) {
    const path = resolve(io.cwd, designFile);
    writeOwnFile(realpathSync(dirname(path)), basename(path), designFileTextOf(result.doc));
  }
  for (const line of result.applied) {
    io.out(`applied      ops[${String(line.index)}] ${JSON.stringify(line.words)}`);
  }
  for (const line of result.failed) {
    io.out(`not-applied  ops[${String(line.index)}] ${JSON.stringify(line.words)}`);
  }
  for (const comment of result.comments) {
    io.out(`comment      ${comment.id} on ${comment.target} ${JSON.stringify(comment.text)}`);
  }
  if (result.note !== null) io.out(`note         ${JSON.stringify(result.note)}`);
  io.out(
    `tc-design: ${String(result.applied.length)} applied, ${String(result.failed.length)} not applied, ` +
      `${String(result.comments.length)} comments`,
  );
  return result.failed.length === 0 ? 0 : 3;
}

function shootArgsOf(args: readonly string[]): { design: string; renderer: string; lang: DesignLang } {
  let design: string | undefined;
  let renderer: string | undefined;
  let lang = 'ru';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--renderer' || arg === '--lang') {
      const value = args[i + 1];
      if (value === undefined) throw new UsageError(USAGE);
      if (arg === '--renderer') renderer = value;
      else lang = value;
      i += 1;
    } else if (design === undefined && !arg.startsWith('--')) {
      design = arg;
    } else {
      throw new UsageError(USAGE);
    }
  }
  if (design === undefined || renderer === undefined) throw new UsageError(USAGE);
  if (!(DESIGN_LANGS as readonly string[]).includes(lang)) {
    throw new UsageError(`tc-design: --lang must be one of ${DESIGN_LANGS.join(', ')}`);
  }
  return { design, renderer, lang: lang as DesignLang };
}

async function shoot(args: readonly string[], io: CliIo): Promise<number> {
  const options = shootArgsOf(args);
  const escape = roundEscapeOf(io.cwd, options.design);
  if (escape !== null) {
    io.out(`FAIL  ${options.design}: ${escape}`);
    return 1;
  }
  const parsed = parseDesignDoc(readBounded(io.cwd, options.design, DESIGN_DOC_MAX_BYTES, 'design'));
  if (!parsed.ok) {
    io.out(`FAIL  ${options.design}: ${reasonText(parsed.reason)}`);
    return 1;
  }
  const shots = shotsOf(parsed.doc);
  if (shots.length > SHOTS_MAX) {
    io.out(
      `FAIL  ${options.design}: ${String(shots.length)} screenshots, over ${String(SHOTS_MAX)}: the board lists ` +
        'at most 40 files per issue; give frames one theme or split the round',
    );
    return 1;
  }
  const rendererHtml = readBounded(io.cwd, options.renderer, RENDERER_MAX_BYTES, 'renderer page');
  // The real folder, and every name shoot writes checked before anything is drawn: a link or hard link checked in
  // under a shot's name would aim the write outside the round (#1266).
  const folder = realpathSync(dirname(resolve(io.cwd, options.design)));
  const targets = [...shots.map((shot) => shot.file), SCREENS_FILE];
  const unsafe = targets.filter((name) => !isPlainOrAbsent(join(folder, name)));
  if (unsafe.length > 0) {
    io.out(
      `FAIL  ${options.design}: ${unsafe.join(', ')} ${unsafe.length === 1 ? 'is' : 'are'} not a plain file of ` +
        'the round (a link, a hard link or a folder); shoot never writes through one',
    );
    return 1;
  }
  const renderer = await (io.renderer ?? defaultRenderer(io.cwd))(rendererHtml, options.lang);
  try {
    for (const shot of shots) {
      writeOwnFile(folder, shot.file, await renderer.render(parsed.doc, shot));
      io.out(`shot  ${shot.file}`);
    }
  } finally {
    await renderer.close();
  }
  for (const file of staleShotsOf(readdirSync(folder), shots)) {
    const info = lstatSync(join(folder, file));
    // unlink of a link removes the link only, never its target; anything else under a shot's name is left alone.
    if (!info.isFile() && !info.isSymbolicLink()) continue;
    rmSync(join(folder, file));
    io.out(`gone  ${file}`);
  }
  writeOwnFile(folder, SCREENS_FILE, screensJsonOf(shots));
  io.out(`tc-design: ${String(shots.length)} screenshots and screens.json`);
  return 0;
}

const SCREENS_FILE = 'screens.json';

/**
 * Why a design file may not be read or written in place, or null. It must be a plain file, and its folder must be
 * reached from the repository without a link: walking up by name, no folder below the first one holding `.git` may
 * be a link, or a committed link (the round, `docs/design`) would carry the root along with it into another
 * checkout on the same runner, and that checkout's design would be rendered, rewritten and cleaned up (#1266).
 * Links above the root (macOS `/tmp`) are not the round's business. The root itself may be a link (`/x/repolink`)
 * only when no repository sits above it: inside one, it is a committed link to another checkout (#1282).
 * Outside a repository the real folder must sit inside the real cwd.
 */
function roundEscapeOf(cwd: string, designFile: string): string | null {
  const path = resolve(cwd, designFile);
  if (!isPlainOrAbsent(path))
    return 'not a plain file (a link, a hard link or a folder); never read or written through';
  if (!existsSync(path)) return null;
  const outside = 'its folder is reached through a link (a linked round or design folder); refused';
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const isLink = lstatSync(dir).isSymbolicLink();
    if (existsSync(join(dir, '.git'))) return isLink && hasRepositoryAbove(dir) ? outside : null;
    if (isLink || dirname(dir) === dir) break;
  }
  if (hasRepositoryAbove(path)) return outside;
  const below = (folder: string, root: string): boolean =>
    folder === root || folder.startsWith(`${root}${sep}`);
  return below(realpathSync(dirname(path)), realpathSync(cwd)) ? null : outside;
}

/** Whether a folder above `path`, by name, holds `.git` (the filesystem root is never one). */
function hasRepositoryAbove(path: string): boolean {
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true;
  }
  return false;
}

function isPlainOrAbsent(path: string): boolean {
  try {
    const info = lstatSync(path);
    return info.isFile() && info.nlink === 1;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
    throw error;
  }
}

/** Writes a file shoot owns directly in the real round folder; `O_NOFOLLOW` refuses a link planted since the check. */
function writeOwnFile(folder: string, name: string, data: Uint8Array | string): void {
  const path = join(folder, name);
  if (!isPlainOrAbsent(path)) throw new Error(`tc-design: ${name} is not a plain file of the round`);
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    for (let done = 0; done < bytes.length;) done += writeSync(fd, bytes, done);
  } finally {
    closeSync(fd);
  }
}

/**
 * Playwright from the product repository's own packages (the cwd), never bundled: `tc-design.mjs` stays one
 * dependency-free file, and the browser is the one the repository's e2e already installs.
 */
function defaultRenderer(cwd: string): (html: string, lang: DesignLang) => Promise<FrameRenderer> {
  return async (html, lang) => {
    const require = createRequire(join(cwd, 'package.json'));
    let entry: string;
    try {
      entry = require.resolve('playwright');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND') {
        throw new UsageError(
          'tc-design: shoot needs Playwright in this repository (npm i -D playwright; npx playwright install chromium)',
        );
      }
      throw error;
    }
    const loaded = (await import(pathToFileURL(entry).href)) as {
      readonly chromium?: PwChromium;
      readonly default?: { readonly chromium?: PwChromium };
    };
    const chromium = loaded.chromium ?? loaded.default?.chromium;
    if (chromium === undefined) throw new UsageError('tc-design: this Playwright has no chromium');
    return playwrightRenderer(chromium, html, lang);
  };
}
