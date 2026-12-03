import type { DesignDocument } from '@shared/contracts';
import type { IssueRecord } from '../github-records';
import {
  boardDecisionsOf,
  boardFeaturesOf,
  boardRoundsOf,
  decisionTreeFilesOf,
  designStampOf,
  inferredDeviceOf,
  inferredStateOf,
  inferredThemeOf,
  issueMentionsOf,
  roundIdsOf,
  roundScreensJsonOf,
  type BoardFeatureSource,
} from './design-board';
import type { DesignDocRead } from './design-doc-read';
import { screenEntriesOf, type TreeEntry } from './design-files';

function blob(path: string, size = 100): TreeEntry {
  return { path, sha: 'b'.repeat(40), size };
}

function issue(number: number, labels: readonly string[], state: 'open' | 'closed' = 'open'): IssueRecord {
  return {
    number,
    title: `Feature ${number}\u200b`,
    body: '',
    htmlUrl: `https://github.com/geeera/team-console/issues/${number}`,
    state,
    labels,
    isPullRequest: false,
    updatedAt: null,
    authorLogin: 'geeera',
    authorAssociation: 'OWNER',
    authorType: 'User',
  };
}

function feature(extra: Partial<BoardFeatureSource> = {}): BoardFeatureSource {
  return { issue: 1, title: 't', state: 'open', labels: [], awaitingApproval: false, ...extra };
}

describe('boardFeaturesOf', () => {
  it('lists labelled issues and unlabelled folders once, awaiting approval first, then the highest number', () => {
    const features = boardFeaturesOf(
      [
        issue(781, ['design:approved']),
        issue(780, ['design:awaiting-approval']),
        issue(780, ['ux-spec']),
        issue(700, ['bug']),
        { ...issue(699, ['design:approved']), isPullRequest: true },
      ],
      [
        blob('docs/design/781-team-graph/v1/mac-01.png'),
        blob('docs/design/766-wizard/phone-01-start.png'),
        blob('docs/design/2024-roadmap/x.md'),
        blob('docs/design/01-paper-desk/x.png'),
        blob('docs/design/500-tool/src/12-gen/build.js'),
        blob('docs/design/12-leaf.png'),
      ],
    );

    expect(features.map((f) => f.issue)).toEqual([780, 781, 766, 500]);
    expect(features[0]).toMatchObject({ awaitingApproval: true, state: 'open', title: 'Feature 780' });
    expect(features[2]).toEqual({
      issue: 766,
      title: 'wizard',
      state: null,
      labels: [],
      awaitingApproval: false,
    });
  });
});

describe('designStampOf', () => {
  it('stamps awaiting, approved and merged by the issue and its linked pull requests', () => {
    expect(
      designStampOf(feature({ awaitingApproval: true, labels: ['design:awaiting-approval'] }), null),
    ).toBe('awaiting');
    expect(designStampOf(feature({ labels: ['design:approved'] }), null)).toBe('approved');
    // GitHub Issues: no pull request data, so a closed approved design counts as merged.
    expect(designStampOf(feature({ state: 'closed', labels: ['design:approved'] }), null)).toBe('merged');
    // Console tracker: merged only with a merged linked pull request.
    expect(designStampOf(feature({ state: 'closed', labels: ['design:approved'] }), [])).toBe('approved');
    expect(designStampOf(feature({ state: 'closed' }), [{ number: 3, state: 'merged' }])).toBe('merged');
    expect(designStampOf(feature({ state: 'closed' }), [{ number: 3, state: 'closed' }])).toBeNull();
    expect(designStampOf(feature({ state: null }), null)).toBeNull();
  });
});

describe('screen inference (G1 fallback)', () => {
  it.each([
    ['phone-01-loaded.png', 'phone', null, 'loaded'],
    ['mac-02-board-dark.png', 'mac', 'dark', 'board'],
    ['01-wizard-375-start-light.png', 'phone', 'light', 'wizard-start'],
    ['03-1440-settings.webp', 'mac', null, 'settings'],
    ['04-800-tablet.png', null, null, 'tablet'],
    ['02.png', null, null, '02'],
    ['mac-dark.png', 'mac', 'dark', 'dark'],
  ])('%s → device %s, theme %s, state %s', (file, device, theme, state) => {
    expect(inferredDeviceOf(file)).toBe(device);
    expect(inferredThemeOf(file)).toBe(theme);
    expect(inferredStateOf(file)).toBe(state);
  });
});

describe('round grouping', () => {
  const issueNumber = 781;
  const base = 'docs/design/781-team-graph';
  const files = [
    blob(`${base}/mac-01-running.png`),
    blob(`${base}/screens.json`),
    blob(`${base}/v1/mac-01-running-dark.png`),
    blob(`${base}/v2/directions/night-mac-01.png`),
    blob(`${base}/v2/screens.json`),
    blob(`${base}/v10/phone-01.png`),
    blob(`${base}/notes/v3/x.png`),
    blob(`${base}/v2`),
  ];

  it('groups files by the vN folder right under the feature, oldest first, the rest in the unnamed round', () => {
    expect(roundIdsOf(files, issueNumber)).toEqual([null, 'v1', 'v2', 'v10']);
  });

  it('finds the screens.json of each round, within the size cap', () => {
    expect(roundScreensJsonOf(files, issueNumber, null, 1000)?.path).toBe(`${base}/screens.json`);
    expect(roundScreensJsonOf(files, issueNumber, 'v2', 1000)?.path).toBe(`${base}/v2/screens.json`);
    expect(roundScreensJsonOf(files, issueNumber, 'v1', 1000)).toBeNull();
    expect(roundScreensJsonOf(files, issueNumber, 'v2', 10)).toBeNull();
  });

  it('builds rounds with screens.json keys over inference, picked and live documents', () => {
    const doc = {
      schema: 'tc-design/v1',
      issue: 781,
      round: 'v2',
      title: 'x',
      picked: 'night',
      frames: [
        {
          id: 'f1',
          name: 'Идёт прогон',
          state: 'running',
          device: 'mac',
          variant: 'night',
          root: { id: 'n1', type: 'stack', children: [] },
        },
      ],
    } as unknown as DesignDocument;
    const docs = new Map<string, DesignDocRead>([
      ['v2', { kind: 'valid', round: 'v2', path: `${base}/v2/design.json`, document: doc }],
      [
        'v3',
        {
          kind: 'invalid',
          round: 'v3',
          path: `${base}/v3/design.json`,
          reason: { code: 'unknown-component', path: 'frames[0].root', detail: 'x', value: 'Blink' },
        },
      ],
    ]);
    const rounds = boardRoundsOf({
      issue: issueNumber,
      files,
      liveRounds: new Set(['v2', 'v3']),
      screenEntries: new Map([
        [
          '',
          screenEntriesOf(
            JSON.stringify([
              {
                file: 'mac-01-running.png',
                title: 'Идёт прогон',
                theme: 'dark',
                state: 'running',
                picked: true,
              },
            ]),
          ),
        ],
        [
          'v2',
          screenEntriesOf(
            JSON.stringify([{ file: 'night-mac-01.png', device: 'mac', variant: 'night', picked: true }]),
          ),
        ],
      ]),
      docs,
    });

    expect(rounds.map((round) => round.id)).toEqual([null, 'v1', 'v2', 'v3', 'v10']);
    const [unnamed, v1, v2, v3] = rounds;
    expect(unnamed).toMatchObject({ live: false, frames: null, docInvalid: null, picked: null });
    // `notes/v3/` is no round: it stays in the unnamed one.
    expect(unnamed?.screens.map((screen) => screen.file)).toEqual(['mac-01-running.png', 'x.png']);
    expect(unnamed?.screens.slice(0, 1)).toEqual([
      {
        path: `${base}/mac-01-running.png`,
        file: 'mac-01-running.png',
        caption: 'Идёт прогон',
        type: 'png',
        device: 'mac',
        theme: 'dark',
        state: 'running',
        variant: null,
        picked: true,
        size: 100,
        tooLarge: false,
      },
    ]);
    expect(v1?.screens[0]).toMatchObject({
      theme: 'dark',
      state: 'running',
      device: 'mac',
      caption: 'running dark',
    });
    expect(v2).toMatchObject({ live: true, picked: 'night', docInvalid: null });
    expect(v2?.frames).toEqual([
      {
        id: 'f1',
        name: 'Идёт прогон',
        state: 'running',
        device: 'mac',
        themes: ['light', 'dark'],
        variant: 'night',
      },
    ]);
    expect(v2?.screens[0]).toMatchObject({ device: 'mac', variant: 'night', picked: true });
    // A round with only a refused document is still listed, with the reason.
    expect(v3).toMatchObject({
      live: true,
      frames: null,
      screens: [],
      docInvalid: { code: 'unknown-component' },
    });
  });

  it('takes picked from a "picked" screens.json entry when no document names it', () => {
    const [round] = boardRoundsOf({
      issue: issueNumber,
      files: [blob(`${base}/v2/day-01.png`), blob(`${base}/v2/night-01.png`)],
      liveRounds: new Set(),
      screenEntries: new Map([
        [
          'v2',
          screenEntriesOf(
            JSON.stringify([
              { file: 'day-01.png', variant: 'day' },
              { file: 'night-01.png', variant: 'night', picked: true },
            ]),
          ),
        ],
      ]),
      docs: new Map(),
    });
    expect(round?.picked).toBe('night');
  });
});

describe('decisions (G3)', () => {
  it('finds #N mentions as GitHub links them, not inside words or entities', () => {
    expect([...issueMentionsOf('Closes #780, see (#781) and #12.\nfoo#99 &#39; #0 #1234567890')]).toEqual([
      780, 781, 12,
    ]);
  });

  it('lists the decision files of the folder from the tree, newest first, and keeps mentions of board features', () => {
    const files = decisionTreeFilesOf(
      [
        blob('docs/decisions/0001-stack.md'),
        blob('docs/decisions/0010-orchestration.md'),
        blob('docs/decisions/README.md'),
        blob('docs/decisions/drafts/0011-x.md'),
        blob('docs/decisions/notes.txt'),
        blob('docs/other/0002.md'),
      ],
      'docs/decisions/',
      'https://github.com/geeera/team-console/blob/abc/',
    );
    expect(files.map((file) => file.name)).toEqual(['0010-orchestration.md', '0001-stack.md']);

    const decisions = boardDecisionsOf(
      files,
      new Map([
        [
          'docs/decisions/0010-orchestration.md',
          { title: 'Console orchestration', mentions: new Set([780, 9, 781]) },
        ],
      ]),
      new Set([780, 781]),
    );
    expect(decisions).toEqual([
      {
        ref: '0010-orchestration',
        title: 'Console orchestration',
        url: 'https://github.com/geeera/team-console/blob/abc/docs/decisions/0010-orchestration.md',
        mentions: [780, 781],
      },
      {
        ref: '0001-stack',
        title: '0001-stack',
        url: 'https://github.com/geeera/team-console/blob/abc/docs/decisions/0001-stack.md',
        mentions: [],
      },
    ]);
  });
});
