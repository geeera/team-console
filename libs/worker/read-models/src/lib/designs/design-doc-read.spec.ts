import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESIGN_DOC_MAX_BYTES } from '@shared/contracts';
import {
  designDocReadOf,
  liveDocEntriesOf,
  manifestDocOf,
  roundNumberOf,
  roundOfPath,
  tooLargeDocRead,
  type LiveDocEntry,
} from './design-doc-read';
import type { TreeEntry } from './design-files';

const WORKSPACE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..');
const FIXTURE = readFileSync(
  join(WORKSPACE, 'libs/shared/contracts/fixtures/design/781-team-graph.design.json'),
  'utf8',
);

function blob(path: string, size = 100): TreeEntry {
  return { path, sha: 'b'.repeat(40), size };
}

const base = 'docs/design/781-team-graph';
const v4: LiveDocEntry = { round: 'v4', entry: blob(`${base}/v4/design.json`) };

describe('rounds', () => {
  it('reads the round from the folder right under the feature folder', () => {
    expect(roundOfPath(`${base}/v2/mac-01.png`, 781)).toBe('v2');
    expect(roundOfPath(`${base}/v2/sub/mac-01.png`, 781)).toBe('v2');
    expect(roundOfPath(`${base}/mac-01.png`, 781)).toBeNull();
    expect(roundOfPath(`${base}/v0/mac-01.png`, 781)).toBeNull();
    expect(roundOfPath(`${base}/v2`, 781)).toBeNull();
    expect(roundOfPath(`${base}/notes/v2/x.png`, 781)).toBeNull();
    expect(roundOfPath(`docs/design/780-x/v2/x.png`, 781)).toBeNull();
    expect([roundNumberOf(null), roundNumberOf('v1'), roundNumberOf('v12')]).toEqual([0, 1, 12]);
  });

  it('finds one design.json per round, directly in the round folder, oldest round first', () => {
    const docs = liveDocEntriesOf(
      [
        blob(`${base}/v10/design.json`),
        blob(`${base}/v2/design.json`),
        blob(`${base}/design.json`),
        blob(`${base}/v3/sub/design.json`),
        blob(`${base}/v3/mac.png`),
      ],
      781,
    );
    expect(docs.map((doc) => doc.round)).toEqual(['v2', 'v10']);
  });
});

describe('designDocReadOf', () => {
  it('accepts a valid document of the folder’s issue and round', () => {
    const read = designDocReadOf(FIXTURE, 781, v4);
    expect(read.kind).toBe('valid');
    expect(manifestDocOf(read)).toMatchObject({
      doc: { round: 'v4', path: v4.entry.path },
      docInvalid: null,
    });
  });

  it('refuses a document that names another issue or round, or fails the check', () => {
    expect(designDocReadOf(FIXTURE, 780, v4)).toMatchObject({
      kind: 'invalid',
      reason: { code: 'shape', path: 'issue' },
    });
    expect(designDocReadOf(FIXTURE, 781, { ...v4, round: 'v5' })).toMatchObject({
      kind: 'invalid',
      reason: { code: 'shape', path: 'round' },
    });
    expect(designDocReadOf('{', 781, v4)).toMatchObject({ kind: 'invalid', reason: { code: 'not-json' } });
    const unknown = FIXTURE.replace('"component": "Banner"', '"component": "Marquee"');
    expect(designDocReadOf(unknown, 781, v4)).toMatchObject({
      kind: 'invalid',
      reason: { code: 'unknown-component' },
    });
    expect(manifestDocOf(designDocReadOf('{', 781, v4))).toMatchObject({
      doc: null,
      docInvalid: { round: 'v4', reason: { code: 'not-json' } },
    });
    expect(manifestDocOf(null)).toEqual({ doc: null, docInvalid: null });
  });

  it('refuses by the tree size before reading', () => {
    expect(tooLargeDocRead(v4)).toBeNull();
    expect(tooLargeDocRead({ ...v4, entry: blob(v4.entry.path, DESIGN_DOC_MAX_BYTES + 1) })).toMatchObject({
      kind: 'invalid',
      reason: { code: 'too-large' },
    });
  });
});
