import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sentinels } from '../testing/fake-console';
import {
  HANDOFF_FILE_MODE,
  HANDOFF_MAX_CHARS,
  fallbackHandoffOf,
  handoffFileOf,
  isHandoffComplete,
  sessionHandoffOf,
  writeHandoffFile,
} from './handoff';

const complete = '## Scope and status\nWorking on #12.\n\n## Queue\n- #13\n\nhandoff: complete\n';

describe('isHandoffComplete', () => {
  it.each<[string, string, boolean]>([
    ['sections and the marker last', complete, true],
    ['trailing blank lines after the marker', `${complete}\n\n  \n`, true],
    ['no marker', '## Scope and status\nWorking.\n', false],
    ['the marker not last', `${complete}One more thing.\n`, false],
    ['the marker inside a line', '## Scope\nnot handoff: complete yet\n', false],
    ['no section heading', 'All done.\nhandoff: complete\n', false],
    ['an empty message', '', false],
  ])('%s → %s', (_label, text, expected) => {
    expect(isHandoffComplete(text)).toBe(expected);
  });
});

describe('sessionHandoffOf', () => {
  it('redacts every secret shape before the text is written', () => {
    const written = sessionHandoffOf(
      `## Scope\nkey ${sentinels.anthropicKey} token ${sentinels.jobToken}\nhandoff: complete`,
    );
    expect(written).not.toContain(sentinels.anthropicKey);
    expect(written).not.toContain(sentinels.jobToken);
    expect(written).toContain('[redacted:');
  });

  it('clips a handoff past its bound', () => {
    expect(sessionHandoffOf('x'.repeat(HANDOFF_MAX_CHARS + 500)).length).toBeLessThan(HANDOFF_MAX_CHARS + 10);
  });
});

describe('fallbackHandoffOf', () => {
  it('says numbers and tool names only, and leaves out a name of another shape', () => {
    const text = fallbackHandoffOf({
      kind: 'task',
      attempt: 2,
      items: [12, 1.5, -3],
      sessions: 1,
      elapsedMinutes: 41,
      contextTokens: 301_000,
      tools: [
        'Read',
        'Bash',
        'mcp__github__get_issue',
        'rm -rf /; echo',
        ...Array.from({ length: 12 }, () => 'Edit'),
      ],
    });
    expect(text).toContain('Items: #12.');
    expect(text).toContain('301000 tokens');
    expect(text).toContain('sessions so far: 1');
    expect(text).not.toContain('rm -rf');
    expect(text).not.toContain('Read,');
    expect(text.match(/Edit/g)).toHaveLength(10);
    expect(isHandoffComplete(text)).toBe(false);
  });
});

describe('writeHandoffFile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tcr-handoff-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the file 0640 and rewrites it on the next handoff', async () => {
    const path = handoffFileOf(dir);
    expect(path).toBe(join(dir, 'handoff.md'));
    expect(await writeHandoffFile(path, 'first, a longer text')).toBe(20);
    await writeHandoffFile(path, 'second');
    expect(await readFile(path, 'utf8')).toBe('second');
    expect((await stat(path)).mode & 0o777).toBe(HANDOFF_FILE_MODE);
  });

  it('never writes through a symlink planted at its path', async () => {
    const target = join(dir, 'elsewhere');
    await writeFile(target, 'untouched');
    await symlink(target, handoffFileOf(dir));
    await expect(writeHandoffFile(handoffFileOf(dir), 'handoff')).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe('untouched');
  });
});
