import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESIGN_DOC_MAX_BYTES } from '@shared/contracts';
import { runCli } from './cli';

const FIXTURE = join(
  import.meta.dirname,
  '../../../libs/shared/contracts/fixtures/design/every-node.design.json',
);
const valid = readFileSync(FIXTURE, 'utf8');

let cwd: string;
let out: string[];
let err: string[];
const run = async (...args: string[]): Promise<number> =>
  runCli(args, { cwd, out: (l) => out.push(l), err: (l) => err.push(l) });

function put(path: string, text: string): void {
  mkdirSync(join(cwd, path, '..'), { recursive: true });
  writeFileSync(join(cwd, path), text);
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'tc-design-'));
  out = [];
  err = [];
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('tc-design check', () => {
  it('passes valid documents found by a glob it expands itself', async () => {
    put('docs/design/781-team/v1/design.json', valid);
    put('docs/design/688-settings/v2/design.json', valid);
    expect(await run('check', 'docs/design/**/design.json')).toBe(0);
    expect(out).toEqual([
      'ok    docs/design/688-settings/v2/design.json',
      'ok    docs/design/781-team/v1/design.json',
      'tc-design: 2 valid, 0 invalid',
    ]);
  });

  it('fails with each invalid file and its one reason', async () => {
    put('a/design.json', valid);
    put('b/design.json', valid.replace('"component": "Card"', '"component": "Foo"'));
    expect(await run('check', 'a/design.json', 'b/design.json')).toBe(1);
    expect(out).toContain(
      'FAIL  b/design.json: unknown-component at frames[0].root.children[1].component: not in the component registry',
    );
    expect(out.at(-1)).toBe('tc-design: 1 valid, 1 invalid');
  });

  it('reports a file that is not JSON', async () => {
    put('design.json', '{');
    expect(await run('check', 'design.json')).toBe(1);
    expect(out[0]).toMatch(/^FAIL {2}design\.json: not-json: /);
  });

  it('refuses a file over the size limit without reading it', async () => {
    put('design.json', ' '.repeat(DESIGN_DOC_MAX_BYTES + 1));
    expect(await run('check', 'design.json')).toBe(1);
    expect(out[0]).toBe(
      `FAIL  design.json: too-large: ${DESIGN_DOC_MAX_BYTES + 1} bytes, over ${DESIGN_DOC_MAX_BYTES}`,
    );
  });

  it('counts a file named twice once', async () => {
    put('design.json', valid);
    expect(await run('check', 'design.json', '*.json')).toBe(0);
    expect(out.at(-1)).toBe('tc-design: 1 valid, 0 invalid');
  });

  it('passes when a glob matches nothing', async () => {
    expect(await run('check', 'docs/design/**/design.json')).toBe(0);
    expect(out).toEqual(['tc-design: no design documents matched']);
  });

  it('is a usage error for a named path that does not exist', async () => {
    expect(await run('check', 'nope.json')).toBe(2);
    expect(err).toEqual(['tc-design: no such file: nope.json']);
    expect(out).toEqual([]);
  });

  it.each([[[]], [['check']], [['lint', 'design.json']]])('is a usage error for %j', async (args) => {
    expect(await run(...args)).toBe(2);
    expect(err[0]).toMatch(/^usage: tc-design check/);
  });
});

describe('tc-design registry', () => {
  it('prints the components and token names the check enforces, as JSON', async () => {
    expect(await run('registry')).toBe(0);
    const registry = JSON.parse(out.join('\n')) as {
      schema: string;
      tokens: Record<string, string[]>;
      components: Record<string, { props: Record<string, unknown>; slots: string[] }>;
      devices: Record<string, { w: number; h: number }>;
    };
    expect(registry.schema).toBe('tc-design/v1');
    expect(registry.tokens['space']).toContain('space-4');
    expect(registry.tokens['textColor']).toContain('text-2');
    expect(Object.keys(registry.components)).toContain('Button');
    expect(registry.components['Chip']?.props).toHaveProperty('tone');
    expect(Object.keys(registry.devices)).toEqual(['mac', 'phone']);
  });

  it('takes no arguments', async () => {
    expect(await run('registry', 'extra')).toBe(2);
  });
});
